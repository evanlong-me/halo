//! Native macOS streaming HTTP client backed by `NSURLSession`.
//! Defaults to HTTP/2; when `http3_enabled` is true for HTTPS targets, sets
//! `assumesHTTP3Capable = true` so QUIC / HTTP/3 is attempted proactively on the
//! first request. Never falls back to `ureq` HTTP/1.1 on macOS.

use super::http_client::{
    HttpStreamHandle, HttpStreamState, finish_done, finish_with_error, handles_map, json_err,
    next_request_id, parse_proxy_url,
};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, NSObject, ProtocolObject};
use objc2::{AnyThread, DefinedClass, define_class, msg_send};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSNumber,
    NSObjectProtocol, NSString, NSURL, NSURLRequestCachePolicy, NSURLResponse, NSURLSession,
    NSURLSessionConfiguration, NSURLSessionDataDelegate, NSURLSessionDataTask,
    NSURLSessionDelegate, NSURLSessionResponseDisposition, NSURLSessionTask,
    NSURLSessionTaskDelegate, NSURLSessionTaskMetrics,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};

struct CancelHandle {
    session: Retained<NSURLSession>,
    task: Retained<NSURLSessionDataTask>,
}

// SAFETY: `NSURLSession::invalidateAndCancel` and `NSURLSessionTask::cancel` are thread-safe.
unsafe impl Send for CancelHandle {}

struct DelegateIvars {
    handle: Arc<HttpStreamHandle>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "HaloUrlSessionDelegate"]
    #[ivars = DelegateIvars]
    struct HaloUrlSessionDelegate;

    unsafe impl NSObjectProtocol for HaloUrlSessionDelegate {}

    unsafe impl NSURLSessionDelegate for HaloUrlSessionDelegate {}

    unsafe impl NSURLSessionTaskDelegate for HaloUrlSessionDelegate {
        #[unsafe(method(URLSession:task:didFinishCollectingMetrics:))]
        fn did_finish_collecting_metrics(
            &self,
            _session: &NSURLSession,
            _task: &NSURLSessionTask,
            metrics: &NSURLSessionTaskMetrics,
        ) {
            let tx_metrics = metrics.transactionMetrics();
            let mut negotiated: Option<String> = None;
            for i in 0..tx_metrics.count() {
                let tx = tx_metrics.objectAtIndex(i);
                if let Some(proto) = tx.networkProtocolName() {
                    let s = proto.to_string();
                    if !s.is_empty() {
                        negotiated = Some(s);
                    }
                }
            }
            if let Some(proto) = negotiated {
                let mut st = self
                    .ivars()
                    .handle
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                st.protocol = Some(proto);
            }
        }

        #[unsafe(method(URLSession:task:didCompleteWithError:))]
        fn did_complete_with_error(
            &self,
            session: &NSURLSession,
            _task: &NSURLSessionTask,
            error: Option<&NSError>,
        ) {
            let handle = &self.ivars().handle;
            if let Some(err) = error {
                if !handle.aborted.load(Ordering::Relaxed) {
                    finish_with_error(handle, err.localizedDescription().to_string());
                } else {
                    finish_done(handle);
                }
            } else {
                finish_done(handle);
            }
            session.finishTasksAndInvalidate();
        }
    }

    unsafe impl NSURLSessionDataDelegate for HaloUrlSessionDelegate {
        #[unsafe(method(URLSession:dataTask:didReceiveResponse:completionHandler:))]
        fn did_receive_response(
            &self,
            _session: &NSURLSession,
            _task: &NSURLSessionDataTask,
            response: &NSURLResponse,
            completion_handler: &block2::DynBlock<dyn Fn(NSURLSessionResponseDisposition)>,
        ) {
            let handle = &self.ivars().handle;
            if handle.aborted.load(Ordering::Relaxed) {
                completion_handler.call((NSURLSessionResponseDisposition::Cancel,));
                return;
            }
            let Some(http) = response.downcast_ref::<NSHTTPURLResponse>() else {
                finish_with_error(handle, "Not an HTTP response".to_string());
                completion_handler.call((NSURLSessionResponseDisposition::Cancel,));
                return;
            };
            let status_code = http.statusCode().clamp(0, u16::MAX as isize) as u16;
            let (keys, values) = http.allHeaderFields().to_vecs();
            let mut hdrs = HashMap::with_capacity(keys.len());
            for (k, v) in keys.iter().zip(values.iter()) {
                if let (Some(ks), Some(vs)) = (
                    k.downcast_ref::<NSString>(),
                    v.downcast_ref::<NSString>(),
                ) {
                    hdrs.insert(ks.to_string().to_ascii_lowercase(), vs.to_string());
                }
            }
            {
                let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
                st.status_code = status_code;
                st.response_headers = hdrs;
                st.headers_ready = true;
                handle.cond.notify_all();
            }
            completion_handler.call((NSURLSessionResponseDisposition::Allow,));
        }

        #[unsafe(method(URLSession:dataTask:didReceiveData:))]
        fn did_receive_data(
            &self,
            _session: &NSURLSession,
            _task: &NSURLSessionDataTask,
            data: &NSData,
        ) {
            let handle = &self.ivars().handle;
            if handle.aborted.load(Ordering::Relaxed) {
                return;
            }
            let bytes = data.to_vec();
            if bytes.is_empty() {
                return;
            }
            let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
            st.chunks.push(bytes);
            handle.cond.notify_all();
        }
    }
);

impl HaloUrlSessionDelegate {
    fn new(handle: Arc<HttpStreamHandle>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(DelegateIvars { handle });
        // SAFETY: `NSObject` designated initializer.
        unsafe { msg_send![super(this), init] }
    }
}

fn build_proxy_dictionary(scheme: &str, host: &str, port: u16) -> Retained<NSDictionary> {
    let enable = NSNumber::new_i32(1);
    let proxy_host = NSString::from_str(host);
    let proxy_port = NSNumber::new_u16(port);

    let enable_obj: &AnyObject = enable.as_ref();
    let host_obj: &AnyObject = proxy_host.as_ref();
    let port_obj: &AnyObject = proxy_port.as_ref();

    let dict: Retained<NSDictionary<NSString, AnyObject>> = if scheme == "socks5" {
        let k_enable = NSString::from_str("SOCKSEnable");
        let k_host = NSString::from_str("SOCKSProxy");
        let k_port = NSString::from_str("SOCKSPort");
        NSDictionary::from_slices(
            &[&*k_enable, &*k_host, &*k_port],
            &[enable_obj, host_obj, port_obj],
        )
    } else {
        let k_http_enable = NSString::from_str("HTTPEnable");
        let k_http_host = NSString::from_str("HTTPProxy");
        let k_http_port = NSString::from_str("HTTPPort");
        let k_https_enable = NSString::from_str("HTTPSEnable");
        let k_https_host = NSString::from_str("HTTPSProxy");
        let k_https_port = NSString::from_str("HTTPSPort");
        NSDictionary::from_slices(
            &[
                &*k_http_enable,
                &*k_http_host,
                &*k_http_port,
                &*k_https_enable,
                &*k_https_host,
                &*k_https_port,
            ],
            &[
                enable_obj, host_obj, port_obj, enable_obj, host_obj, port_obj,
            ],
        )
    };
    // SAFETY: `NSDictionary<NSString, AnyObject>` has identical runtime layout to untyped `NSDictionary`.
    unsafe { Retained::cast_unchecked::<NSDictionary>(dict) }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn start(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body_bytes: Vec<u8>,
    timeout_ms: u64,
    proxy_mode: String,
    proxy_url: String,
    bypass: bool,
    http3_enabled: bool,
) -> Result<String, String> {
    let custom_proxy = if !bypass && proxy_mode == "custom" && !proxy_url.trim().is_empty() {
        match parse_proxy_url(&proxy_url) {
            Ok(parsed) => Some(parsed),
            Err(msg) => return json_err(&msg),
        }
    } else {
        None
    };

    autoreleasepool(|_| {
        let Some(ns_url) = NSURL::URLWithString(&NSString::from_str(&url)) else {
            return json_err("Invalid URL");
        };

        let config = NSURLSessionConfiguration::ephemeralSessionConfiguration();
        let timeout_secs = (timeout_ms as f64) / 1000.0;
        config.setTimeoutIntervalForRequest(timeout_secs);
        config.setTimeoutIntervalForResource(timeout_secs);

        if bypass || proxy_mode == "direct" {
            let empty: Retained<NSDictionary> = NSDictionary::new();
            // SAFETY: Empty dictionary disables system proxy lookup for this session.
            unsafe {
                config.setConnectionProxyDictionary(Some(&empty));
            }
        } else if let Some((scheme, host, port)) = custom_proxy {
            let proxy_dict = build_proxy_dictionary(&scheme, &host, port);
            // SAFETY: Keys and value types follow `CFNetwork` proxy dictionary specification.
            unsafe {
                config.setConnectionProxyDictionary(Some(&proxy_dict));
            }
        }

        let request = NSMutableURLRequest::requestWithURL(&ns_url);
        request.setHTTPMethod(&NSString::from_str(&method));
        request.setCachePolicy(NSURLRequestCachePolicy::ReloadIgnoringLocalCacheData);
        request.setTimeoutInterval(timeout_secs);

        let is_https = url.to_ascii_lowercase().starts_with("https://");
        request.setAssumesHTTP3Capable(http3_enabled && is_https);

        for (k, v) in &headers {
            request.setValue_forHTTPHeaderField(
                Some(&NSString::from_str(v)),
                &NSString::from_str(k),
            );
        }
        if !body_bytes.is_empty() {
            request.setHTTPBody(Some(&NSData::with_bytes(&body_bytes)));
        }

        let req_id = next_request_id();
        let handle = Arc::new(HttpStreamHandle {
            state: Mutex::new(HttpStreamState {
                chunks: Vec::new(),
                headers_ready: false,
                headers_delivered: false,
                status_code: 0,
                response_headers: HashMap::new(),
                protocol: None,
                done: false,
                error_message: None,
            }),
            cond: Condvar::new(),
            aborted: AtomicBool::new(false),
            cancel: Mutex::new(None),
        });

        let delegate = HaloUrlSessionDelegate::new(Arc::clone(&handle));
        // SAFETY: Session retains delegate on its own serial operation queue until invalidated.
        let session = unsafe {
            NSURLSession::sessionWithConfiguration_delegate_delegateQueue(
                &config,
                Some(ProtocolObject::from_ref(&*delegate)),
                None,
            )
        };
        let task = session.dataTaskWithRequest(&request);

        let cancel_handle = CancelHandle {
            session: session.clone(),
            task: task.clone(),
        };
        {
            let mut slot = handle.cancel.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(Box::new(move || {
                cancel_handle.task.cancel();
                cancel_handle.session.invalidateAndCancel();
            }));
        }

        {
            let mut map = handles_map().lock().unwrap_or_else(|e| e.into_inner());
            map.insert(req_id, Arc::clone(&handle));
        }

        task.resume();
        Ok(serde_json::json!({ "ok": true, "requestId": req_id }).to_string())
    })
}
