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

