#import "cursor_common.h"

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        BOOL bootDark = haloIsSystemDarkMode();
        [app setAppearance:[NSAppearance appearanceNamed:(bootDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua)]];

        HaloCursorController *controller = [[HaloCursorController alloc] init];
        NSMutableArray<NSDictionary *> *pendingBatch = [NSMutableArray arrayWithCapacity:16];
        __block BOOL flushScheduled = NO;
        NSLock *batchLock = [[NSLock alloc] init];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char *lineBuf = NULL;
            size_t lineCap = 0;
            ssize_t lineLen = 0;
            while ((lineLen = getline(&lineBuf, &lineCap, stdin)) > 0) {
                NSData *data = [NSData dataWithBytes:lineBuf length:(NSUInteger)lineLen];
                NSError *err = nil;
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
                if ([obj isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)obj;
                    NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
                    BOOL needSchedule = NO;
                    [batchLock lock];
                    // Same-frame coalescing: collapse back-to-back telemetry/status/move duplicates
                    // before the main runloop drains the batch so rapid bursts never flicker!
                    // Never coalesce across a `mirrorSystemCursor` state transition (e.g. true -> false lock).
                    NSDictionary *last = pendingBatch.lastObject;
                    NSString *lastCmd = [last[@"cmd"] isKindOfClass:[NSString class]] ? last[@"cmd"] : @"";
                    id curMirror = dict[@"mirrorSystemCursor"];
                    id lastMirror = last[@"mirrorSystemCursor"];
                    BOOL sameMirror = (curMirror == lastMirror) || (curMirror != nil && [curMirror isEqual:lastMirror]);
                    if (last && (([cmd isEqualToString:@"audio_level"] && [lastCmd isEqualToString:@"audio_level"])
                                 || ([cmd isEqualToString:@"status"] && [lastCmd isEqualToString:@"status"])
                                 || ([cmd isEqualToString:@"drag_move"] && [lastCmd isEqualToString:@"drag_move"] && sameMirror)
                                 || ([cmd isEqualToString:@"glide_step"] && [lastCmd isEqualToString:@"glide_step"] && sameMirror))) {
                        pendingBatch[pendingBatch.count - 1] = dict;
                    } else {
                        [pendingBatch addObject:dict];
                    }
                    if (!flushScheduled) {
                        flushScheduled = YES;
                        needSchedule = YES;
                    }
                    [batchLock unlock];
                    if (needSchedule) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            NSArray<NSDictionary *> *batch = nil;
                            [batchLock lock];
                            batch = [pendingBatch copy];
                            [pendingBatch removeAllObjects];
                            flushScheduled = NO;
                            [batchLock unlock];
                            for (NSDictionary *item in batch) {
                                [controller handlePayload:item];
                            }
                        });
                    }
                }
            }
            free(lineBuf);
            dispatch_async(dispatch_get_main_queue(), ^{
                [NSApp terminate:nil];
            });
        });

        [app run];
    }
    return 0;
}
