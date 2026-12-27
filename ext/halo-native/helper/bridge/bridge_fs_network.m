#import "bridge_common.h"

// ============================================================================
// 8. Event-Driven macOS FSEvents Workspace Watcher (Zero Polling)
// ============================================================================

typedef void (*HaloFsWatchCallback)(const char *paths_json, void *ctx);

static os_unfair_lock g_fs_watch_lock = OS_UNFAIR_LOCK_INIT;
static FSEventStreamRef g_fs_watch_stream = NULL;
static dispatch_queue_t g_fs_watch_queue = NULL;
static HaloFsWatchCallback g_fs_watch_cb = NULL;
static void *g_fs_watch_ctx = NULL;

static void haloFsWatchStreamCallback(
    ConstFSEventStreamRef streamRef,
    void *clientCallBackInfo,
    size_t numEvents,
    void *eventPaths,
    const FSEventStreamEventFlags eventFlags[],
    const FSEventStreamEventId eventIds[]
) {
    (void)streamRef;
    (void)clientCallBackInfo;
    (void)eventFlags;
    (void)eventIds;
    @autoreleasepool {
        os_unfair_lock_lock(&g_fs_watch_lock);
        HaloFsWatchCallback cb = g_fs_watch_cb;
        void *ctx = g_fs_watch_ctx;
        os_unfair_lock_unlock(&g_fs_watch_lock);

        if (!cb || numEvents == 0 || !eventPaths) {
            return;
        }

        NSArray<NSString *> *paths = (__bridge NSArray<NSString *> *)eventPaths;
        if (![paths isKindOfClass:[NSArray class]] || paths.count == 0) {
            return;
        }

        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:paths options:0 error:nil];
        if (!jsonData || jsonData.length == 0) {
            return;
        }
        NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        if (!jsonStr || jsonStr.length == 0) {
            return;
        }
        cb(jsonStr.UTF8String, ctx);
    }
}

void halo_fs_watch_stop(void) {
    FSEventStreamRef oldStream = NULL;
    os_unfair_lock_lock(&g_fs_watch_lock);
    oldStream = g_fs_watch_stream;
    g_fs_watch_stream = NULL;
    g_fs_watch_cb = NULL;
    g_fs_watch_ctx = NULL;
    os_unfair_lock_unlock(&g_fs_watch_lock);

    if (oldStream) {
        FSEventStreamStop(oldStream);
        FSEventStreamInvalidate(oldStream);
        FSEventStreamRelease(oldStream);
    }
}

int32_t halo_fs_watch_start(
    const char *paths_json,
    HaloFsWatchCallback cb,
    void *ctx
) {
    halo_fs_watch_stop();
    if (!paths_json || !cb) {
        return 0;
    }

    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:paths_json length:strlen(paths_json)];
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![parsed isKindOfClass:[NSArray class]]) {
            return 0;
        }
        NSMutableArray<NSString *> *cleanPaths = [NSMutableArray array];
        NSMutableSet<NSString *> *seen = [NSMutableSet set];
        for (id item in (NSArray *)parsed) {
            if (![item isKindOfClass:[NSString class]]) continue;
            NSString *s = [(NSString *)item stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (s.length == 0 || [seen containsObject:s]) continue;
            [seen addObject:s];
            [cleanPaths addObject:s];
        }
        if (cleanPaths.count == 0) {
            return 0;
        }

        static dispatch_once_t queueOnce;
        dispatch_once(&queueOnce, ^{
            g_fs_watch_queue = dispatch_queue_create("me.evanlong.halo.fsevents", DISPATCH_QUEUE_SERIAL);
        });

        FSEventStreamContext streamCtx = { 0, NULL, NULL, NULL, NULL };
        FSEventStreamCreateFlags flags =
            kFSEventStreamCreateFlagUseCFTypes |
            kFSEventStreamCreateFlagFileEvents |
            kFSEventStreamCreateFlagNoDefer;

        FSEventStreamRef stream = FSEventStreamCreate(
            kCFAllocatorDefault,
            &haloFsWatchStreamCallback,
            &streamCtx,
            (__bridge CFArrayRef)cleanPaths,
            kFSEventStreamEventIdSinceNow,
            0.20,
            flags
        );
        if (!stream) {
            return 0;
        }

        os_unfair_lock_lock(&g_fs_watch_lock);
        g_fs_watch_stream = stream;
        g_fs_watch_cb = cb;
        g_fs_watch_ctx = ctx;
        os_unfair_lock_unlock(&g_fs_watch_lock);

        FSEventStreamSetDispatchQueue(stream, g_fs_watch_queue);
        if (!FSEventStreamStart(stream)) {
            halo_fs_watch_stop();
            return 0;
        }
        return 1;
    }
}

// ============================================================================
// 8. Native Network Proxy Inspection & Streaming HTTP Bridge (NSURLSession)
// ============================================================================

static char *haloDupJsonDict(NSDictionary *dict) {
    if (!dict) return NULL;
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
    if (!data || err) return NULL;
    NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return str ? strdup(str.UTF8String) : NULL;
}

char *halo_get_system_proxy_json(void) {
    @autoreleasepool {
        CFDictionaryRef raw = SCDynamicStoreCopyProxies(NULL);
        NSDictionary *dict = raw ? CFBridgingRelease(raw) : @{};

        BOOL httpEnabled = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPEnable] boolValue];
        NSString *httpProxy = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPProxy] isKindOfClass:[NSString class]]
            ? dict[(__bridge NSString *)kCFNetworkProxiesHTTPProxy]
            : @"";
        NSInteger httpPort = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPPort] integerValue];

        BOOL httpsEnabled = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPSEnable] boolValue];
        NSString *httpsProxy = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPSProxy] isKindOfClass:[NSString class]]
            ? dict[(__bridge NSString *)kCFNetworkProxiesHTTPSProxy]
            : @"";
        NSInteger httpsPort = [dict[(__bridge NSString *)kCFNetworkProxiesHTTPSPort] integerValue];

        BOOL socksEnabled = [dict[(__bridge NSString *)kCFNetworkProxiesSOCKSEnable] boolValue];
        NSString *socksProxy = [dict[(__bridge NSString *)kCFNetworkProxiesSOCKSProxy] isKindOfClass:[NSString class]]
            ? dict[(__bridge NSString *)kCFNetworkProxiesSOCKSProxy]
            : @"";
        NSInteger socksPort = [dict[(__bridge NSString *)kCFNetworkProxiesSOCKSPort] integerValue];

        BOOL pacEnabled = [dict[(__bridge NSString *)kCFNetworkProxiesProxyAutoConfigEnable] boolValue];
        NSString *pacUrl = [dict[(__bridge NSString *)kCFNetworkProxiesProxyAutoConfigURLString] isKindOfClass:[NSString class]]
            ? dict[(__bridge NSString *)kCFNetworkProxiesProxyAutoConfigURLString]
            : @"";

        NSString *suggestedUrl = @"";
        NSString *summary = @"未开启系统代理（直连）";
        if (httpsEnabled && httpsProxy.length > 0 && httpsPort > 0) {
            suggestedUrl = [NSString stringWithFormat:@"http://%@:%ld", httpsProxy, (long)httpsPort];
            summary = [NSString stringWithFormat:@"HTTP/HTTPS %@:%ld", httpsProxy, (long)httpsPort];
        } else if (httpEnabled && httpProxy.length > 0 && httpPort > 0) {
            suggestedUrl = [NSString stringWithFormat:@"http://%@:%ld", httpProxy, (long)httpPort];
            summary = [NSString stringWithFormat:@"HTTP %@:%ld", httpProxy, (long)httpPort];
        } else if (socksEnabled && socksProxy.length > 0 && socksPort > 0) {
            suggestedUrl = [NSString stringWithFormat:@"socks5://%@:%ld", socksProxy, (long)socksPort];
            summary = [NSString stringWithFormat:@"SOCKS5 %@:%ld", socksProxy, (long)socksPort];
        } else if (pacEnabled && pacUrl.length > 0) {
            summary = [NSString stringWithFormat:@"PAC %@", pacUrl];
        }

        return haloDupJsonDict(@{
            @"httpEnabled": @(httpEnabled),
            @"httpProxy": httpProxy ?: @"",
            @"httpPort": @(httpPort),
            @"httpsEnabled": @(httpsEnabled),
            @"httpsProxy": httpsProxy ?: @"",
            @"httpsPort": @(httpsPort),
            @"socksEnabled": @(socksEnabled),
            @"socksProxy": socksProxy ?: @"",
            @"socksPort": @(socksPort),
            @"pacEnabled": @(pacEnabled),
            @"pacUrl": pacUrl ?: @"",
            @"suggestedProxyUrl": suggestedUrl ?: @"",
            @"summary": summary ?: @"",
        });
    }
}

@interface HaloHttpStreamHandle : NSObject <NSURLSessionDataDelegate>
@property (nonatomic, assign) uint64_t requestId;
@property (nonatomic, strong) NSCondition *cond;
@property (nonatomic, strong) NSURLSession *session;
@property (nonatomic, strong) NSURLSessionDataTask *task;
@property (nonatomic, strong) NSMutableArray<NSData *> *chunks;
@property (nonatomic, assign) BOOL headersReady;
@property (nonatomic, assign) BOOL headersDelivered;
@property (nonatomic, assign) NSInteger statusCode;
@property (nonatomic, copy) NSDictionary<NSString *, NSString *> *responseHeaders;
@property (nonatomic, assign) BOOL done;
@property (nonatomic, copy) NSString *errorMessage;
@property (nonatomic, copy) NSString *proxyUser;
@property (nonatomic, copy) NSString *proxyPassword;
@end

@implementation HaloHttpStreamHandle

- (instancetype)initWithId:(uint64_t)reqId {
    self = [super init];
    if (self) {
        _requestId = reqId;
        _cond = [[NSCondition alloc] init];
        _chunks = [NSMutableArray array];
        _responseHeaders = @{};
    }
    return self;
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)dataTask
didReceiveResponse:(NSURLResponse *)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    (void)session;
    (void)dataTask;
    NSMutableDictionary<NSString *, NSString *> *hdrs = [NSMutableDictionary dictionary];
    NSInteger code = 200;
    if ([response isKindOfClass:[NSHTTPURLResponse class]]) {
        NSHTTPURLResponse *httpResp = (NSHTTPURLResponse *)response;
        code = httpResp.statusCode;
        NSDictionary *all = httpResp.allHeaderFields;
        for (id key in all) {
            if ([key isKindOfClass:[NSString class]]) {
                id val = all[key];
                NSString *k = [(NSString *)key lowercaseString];
                NSString *v = [val isKindOfClass:[NSString class]] ? val : [val description];
                if (k && v) hdrs[k] = v;
            }
        }
    }
    [self.cond lock];
    self.statusCode = code;
    self.responseHeaders = hdrs;
    self.headersReady = YES;
    [self.cond broadcast];
    [self.cond unlock];
    completionHandler(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)dataTask
    didReceiveData:(NSData *)data {
    (void)session;
    (void)dataTask;
    if (data.length == 0) return;
    [self.cond lock];
    [self.chunks addObject:[data copy]];
    [self.cond broadcast];
    [self.cond unlock];
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
didCompleteWithError:(NSError *)error {
    (void)session;
    (void)task;
    [self.cond lock];
    if (error) {
        if (error.code == NSURLErrorCancelled) {
            if (!self.errorMessage.length) self.errorMessage = @"Aborted";
        } else {
            self.errorMessage = error.localizedDescription ?: @"Network request failed";
        }
    }
    self.done = YES;
    [self.cond broadcast];
    [self.cond unlock];
    [self.session finishTasksAndInvalidate];
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge
 completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential * _Nullable))completionHandler {
    (void)session;
    (void)task;
    NSURLProtectionSpace *space = challenge.protectionSpace;
    if (space.isProxy &&
        self.proxyUser.length > 0 &&
        challenge.previousFailureCount == 0) {
        NSURLCredential *cred = [NSURLCredential credentialWithUser:self.proxyUser
                                                           password:(self.proxyPassword ?: @"")
                                                        persistence:NSURLCredentialPersistenceForSession];
        completionHandler(NSURLSessionAuthChallengeUseCredential, cred);
        return;
    }
    completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, nil);
}

@end

static os_unfair_lock g_http_lock = OS_UNFAIR_LOCK_INIT;
static NSMutableDictionary<NSNumber *, HaloHttpStreamHandle *> *g_http_handles = nil;
static uint64_t g_http_next_id = 1;
static NSOperationQueue *g_http_queue = nil;

static NSArray<NSString *> *haloParseBypassList(NSString *raw) {
    if (!raw || raw.length == 0) return @[@"localhost", @"127.0.0.1", @"::1", @"*.local"];
    NSMutableArray<NSString *> *items = [NSMutableArray array];
    NSCharacterSet *seps = [NSCharacterSet characterSetWithCharactersInString:@",;\n "];
    for (NSString *part in [raw componentsSeparatedByCharactersInSet:seps]) {
        NSString *trimmed = [part stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (trimmed.length > 0) {
            [items addObject:trimmed];
        }
    }
    if (items.count == 0) {
        return @[@"localhost", @"127.0.0.1", @"::1", @"*.local"];
    }
    return items;
}

char *halo_http_start_json(const char *spec_json) {
    if (!spec_json) {
        return haloDupJsonDict(@{@"ok": @NO, @"error": @"Empty request spec"});
    }
    @autoreleasepool {
        NSData *specData = [NSData dataWithBytes:spec_json length:strlen(spec_json)];
        id parsed = [NSJSONSerialization JSONObjectWithData:specData options:0 error:nil];
        if (![parsed isKindOfClass:[NSDictionary class]]) {
            return haloDupJsonDict(@{@"ok": @NO, @"error": @"Invalid request JSON"});
        }
        NSDictionary *spec = (NSDictionary *)parsed;
        NSString *urlStr = [spec[@"url"] isKindOfClass:[NSString class]] ? spec[@"url"] : @"";
        NSURL *url = [NSURL URLWithString:urlStr];
        if (!url) {
            return haloDupJsonDict(@{@"ok": @NO, @"error": @"Invalid URL"});
        }
        NSString *method = [spec[@"method"] isKindOfClass:[NSString class]] && [spec[@"method"] length] > 0
            ? spec[@"method"]
            : @"GET";
        double timeoutMs = [spec[@"timeoutMs"] respondsToSelector:@selector(doubleValue)]
            ? [spec[@"timeoutMs"] doubleValue]
            : 180000.0;
        if (timeoutMs < 1000.0) timeoutMs = 1000.0;
        if (timeoutMs > 600000.0) timeoutMs = 600000.0;

        NSString *proxyMode = [spec[@"proxyMode"] isKindOfClass:[NSString class]] ? spec[@"proxyMode"] : @"system";
        NSString *proxyUrlStr = [spec[@"proxyUrl"] isKindOfClass:[NSString class]]
            ? [spec[@"proxyUrl"] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]]
            : @"";
        NSString *noProxyStr = [spec[@"noProxy"] isKindOfClass:[NSString class]] ? spec[@"noProxy"] : @"";

        NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        cfg.timeoutIntervalForRequest = timeoutMs / 1000.0;
        cfg.timeoutIntervalForResource = MAX(timeoutMs / 1000.0, 300.0);
        cfg.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        cfg.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
        cfg.HTTPShouldSetCookies = NO;

        NSString *proxyUser = nil;
        NSString *proxyPass = nil;

        if ([proxyMode isEqualToString:@"direct"]) {
            cfg.connectionProxyDictionary = @{};
        } else if ([proxyMode isEqualToString:@"custom"] && proxyUrlStr.length > 0) {
            NSString *normalizedProxy = [proxyUrlStr containsString:@"://"]
                ? proxyUrlStr
                : [@"http://" stringByAppendingString:proxyUrlStr];
            NSURLComponents *comps = [NSURLComponents componentsWithString:normalizedProxy];
            NSString *scheme = [comps.scheme lowercaseString] ?: @"http";
            NSString *host = comps.host;
            NSNumber *port = comps.port;
            if (!host || host.length == 0 || !port || port.integerValue <= 0 || port.integerValue > 65535) {
                return haloDupJsonDict(@{
                    @"ok": @NO,
                    @"error": @"自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891",
                });
            }
            proxyUser = comps.user;
            proxyPass = comps.password;
            NSMutableDictionary *proxyDict = [NSMutableDictionary dictionary];
            if ([scheme isEqualToString:@"socks5"] || [scheme isEqualToString:@"socks5h"] || [scheme isEqualToString:@"socks"]) {
                proxyDict[(__bridge NSString *)kCFNetworkProxiesSOCKSEnable] = @YES;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesSOCKSProxy] = host;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesSOCKSPort] = port;
            } else if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) {
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPEnable] = @YES;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPProxy] = host;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPPort] = port;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPSEnable] = @YES;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPSProxy] = host;
                proxyDict[(__bridge NSString *)kCFNetworkProxiesHTTPSPort] = port;
            } else {
                return haloDupJsonDict(@{
                    @"ok": @NO,
                    @"error": @"暂不支持的代理协议，请使用 http://、https:// 或 socks5://",
                });
            }
            proxyDict[(__bridge NSString *)kCFNetworkProxiesExceptionsList] = haloParseBypassList(noProxyStr);
            cfg.connectionProxyDictionary = proxyDict;
        }

        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
        req.HTTPMethod = method;
        req.timeoutInterval = timeoutMs / 1000.0;
        if ([spec[@"headers"] isKindOfClass:[NSDictionary class]]) {
            NSDictionary *hdrs = (NSDictionary *)spec[@"headers"];
            for (id k in hdrs) {
                if ([k isKindOfClass:[NSString class]] && [hdrs[k] isKindOfClass:[NSString class]]) {
                    [req setValue:hdrs[k] forHTTPHeaderField:k];
                }
            }
        }
        if ([spec[@"bodyBase64"] isKindOfClass:[NSString class]]) {
            NSString *b64 = (NSString *)spec[@"bodyBase64"];
            if (b64.length > 0) {
                NSData *bodyData = [[NSData alloc] initWithBase64EncodedString:b64 options:0];
                if (bodyData) req.HTTPBody = bodyData;
            }
        }

        static dispatch_once_t queueOnce;
        dispatch_once(&queueOnce, ^{
            g_http_queue = [[NSOperationQueue alloc] init];
            g_http_queue.name = @"me.evanlong.halo.http";
            g_http_queue.maxConcurrentOperationCount = 16;
        });

        os_unfair_lock_lock(&g_http_lock);
        if (!g_http_handles) g_http_handles = [NSMutableDictionary dictionary];
        uint64_t reqId = g_http_next_id++;
        HaloHttpStreamHandle *handle = [[HaloHttpStreamHandle alloc] initWithId:reqId];
        handle.proxyUser = proxyUser;
        handle.proxyPassword = proxyPass;
        g_http_handles[@(reqId)] = handle;
        os_unfair_lock_unlock(&g_http_lock);

        NSURLSession *session = [NSURLSession sessionWithConfiguration:cfg
                                                              delegate:handle
                                                         delegateQueue:g_http_queue];
        handle.session = session;
        NSURLSessionDataTask *task = [session dataTaskWithRequest:req];
        handle.task = task;
        [task resume];

        return haloDupJsonDict(@{@"ok": @YES, @"requestId": @(reqId)});
    }
}

char *halo_http_poll_json(uint64_t request_id, int32_t wait_ms) {
    @autoreleasepool {
        os_unfair_lock_lock(&g_http_lock);
        HaloHttpStreamHandle *handle = g_http_handles ? g_http_handles[@(request_id)] : nil;
        os_unfair_lock_unlock(&g_http_lock);

        if (!handle) {
            return haloDupJsonDict(@{
                @"ok": @NO,
                @"done": @YES,
                @"error": @"HTTP request handle not found",
            });
        }

        int32_t clampedWait = wait_ms < 0 ? 0 : (wait_ms > 2000 ? 2000 : wait_ms);
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:((double)clampedWait / 1000.0)];

        [handle.cond lock];
        while (!(handle.headersReady && !handle.headersDelivered) &&
               handle.chunks.count == 0 &&
               !handle.done) {
            if (clampedWait <= 0) break;
            if (![handle.cond waitUntilDate:deadline]) break;
        }

        BOOL ready = handle.headersReady;
        if (ready) handle.headersDelivered = YES;
        NSInteger status = handle.statusCode;
        NSDictionary *headers = handle.responseHeaders ?: @{};
        BOOL done = handle.done;
        NSString *errMsg = handle.errorMessage;

        NSData *merged = nil;
        if (handle.chunks.count == 1) {
            merged = handle.chunks[0];
            [handle.chunks removeAllObjects];
        } else if (handle.chunks.count > 1) {
            NSMutableData *buf = [NSMutableData data];
            for (NSData *c in handle.chunks) {
                [buf appendData:c];
            }
            [handle.chunks removeAllObjects];
            merged = buf;
        }
        BOOL removeNow = (done && handle.chunks.count == 0);
        [handle.cond unlock];

        if (removeNow) {
            os_unfair_lock_lock(&g_http_lock);
            [g_http_handles removeObjectForKey:@(request_id)];
            os_unfair_lock_unlock(&g_http_lock);
        }

        NSMutableDictionary *resp = [NSMutableDictionary dictionaryWithDictionary:@{
            @"ok": @YES,
            @"ready": @(ready),
            @"status": @(status),
            @"headers": headers,
            @"done": @(done),
        }];
        if (merged && merged.length > 0) {
            resp[@"chunkBase64"] = [merged base64EncodedStringWithOptions:0];
        }
        if (errMsg && errMsg.length > 0) {
            resp[@"error"] = errMsg;
        }
        return haloDupJsonDict(resp);
    }
}

void halo_http_abort(uint64_t request_id) {
    @autoreleasepool {
        os_unfair_lock_lock(&g_http_lock);
        HaloHttpStreamHandle *handle = g_http_handles ? g_http_handles[@(request_id)] : nil;
        if (handle) {
            [g_http_handles removeObjectForKey:@(request_id)];
        }
        os_unfair_lock_unlock(&g_http_lock);

        if (!handle) return;
        [handle.task cancel];
        [handle.session invalidateAndCancel];
        [handle.cond lock];
        handle.done = YES;
        if (!handle.errorMessage.length) handle.errorMessage = @"Aborted";
        [handle.cond broadcast];
        [handle.cond unlock];
    }
}
