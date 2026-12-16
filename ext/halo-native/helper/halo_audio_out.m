// Low-latency streaming PCM16 mono audio playback daemon for Halo Realtime mode.
// Uses AVAudioEngine + AVAudioPlayerNode for gapless chunk playback and <10ms barge-in stop.
//
// Stdin (NDJSON):
//   {"cmd":"play","base64":"<pcm16_le_mono>","sampleRate":24000}
//   {"cmd":"stop"}
//   {"cmd":"quit"}
//
// Stdout (NDJSON):
//   {"event":"ready"}
//   {"event":"idle"}

#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <stdatomic.h>
#import <stdio.h>

@interface HaloStreamAudioPlayer : NSObject
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) AVAudioPlayerNode *playerNode;
@property(nonatomic, strong) AVAudioFormat *currentFormat;
@property(nonatomic, assign) double currentRate;
@property(nonatomic, assign) int pendingBuffers;
@property(nonatomic, assign) uint64_t generation;
@end

@implementation HaloStreamAudioPlayer

- (instancetype)init {
    self = [super init];
    if (self) {
        _engine = [[AVAudioEngine alloc] init];
        _playerNode = [[AVAudioPlayerNode alloc] init];
        [_engine attachNode:_playerNode];
        _currentRate = 0.0;
        _pendingBuffers = 0;
        _generation = 0;
    }
    return self;
}

- (void)ensureEngineForRate:(double)sampleRate {
    if (sampleRate < 8000.0 || sampleRate > 48000.0) sampleRate = 24000.0;
    if (_currentRate != sampleRate || !_currentFormat) {
        [_playerNode stop];
        [_engine stop];
        _currentRate = sampleRate;
        _currentFormat = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32
                                                          sampleRate:sampleRate
                                                            channels:1
                                                         interleaved:NO];
        [_engine connect:_playerNode to:_engine.mainMixerNode format:_currentFormat];
    }
    if (!_engine.isRunning) {
        NSError *err = nil;
        [_engine prepare];
        [_engine startAndReturnError:&err];
    }
    if (!_playerNode.isPlaying) {
        [_playerNode play];
    }
}

- (void)enqueuePcm16Data:(NSData *)pcmData sampleRate:(double)sampleRate {
    if (!pcmData || pcmData.length < 2) return;
    [self ensureEngineForRate:sampleRate];

    NSUInteger frameCount = pcmData.length / sizeof(int16_t);
    AVAudioPCMBuffer *buf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:_currentFormat
                                                          frameCapacity:(AVAudioFrameCount)frameCount];
    if (!buf || !buf.floatChannelData) return;
    buf.frameLength = (AVAudioFrameCount)frameCount;

    const int16_t *src = (const int16_t *)pcmData.bytes;
    float *dst = buf.floatChannelData[0];
    for (NSUInteger i = 0; i < frameCount; i++) {
        dst[i] = (float)src[i] / 32768.0f;
    }

    // 2ms click-free fade-in when starting playback from silence
    if (_pendingBuffers == 0 && frameCount > 1) {
        NSUInteger ramp = frameCount < 48 ? frameCount : 48;
        for (NSUInteger i = 0; i < ramp; i++) {
            dst[i] *= (float)i / (float)ramp;
        }
    }

    uint64_t gen = _generation;
    _pendingBuffers += 1;

    __weak HaloStreamAudioPlayer *weakSelf = self;
    [_playerNode scheduleBuffer:buf completionCallbackType:AVAudioPlayerNodeCompletionDataPlayedBack completionHandler:^(AVAudioPlayerNodeCompletionCallbackType callbackType) {
        (void)callbackType;
        dispatch_async(dispatch_get_main_queue(), ^{
            HaloStreamAudioPlayer *strongSelf = weakSelf;
            if (!strongSelf || strongSelf.generation != gen) return;
            strongSelf.pendingBuffers -= 1;
            if (strongSelf.pendingBuffers <= 0) {
                strongSelf.pendingBuffers = 0;
                fprintf(stdout, "{\"event\":\"idle\"}\n");
                fflush(stdout);
            }
        });
    }];
}

- (void)stopImmediately {
    _generation += 1;
    _pendingBuffers = 0;
    [_playerNode stop];
    if (_engine.isRunning) {
        [_playerNode play];
    }
}

@end

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        HaloStreamAudioPlayer *player = [[HaloStreamAudioPlayer alloc] init];
        fprintf(stdout, "{\"event\":\"ready\"}\n");
        fflush(stdout);

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            // Dynamic line reading to handle large base64 PCM payloads cleanly
            size_t cap = 256 * 1024;
            char *lineBuf = (char *)malloc(cap);
            if (!lineBuf) exit(1);

            while (1) {
                size_t len = 0;
                int ch;
                while ((ch = fgetc(stdin)) != EOF) {
                    if (ch == '\n') break;
                    if (len + 2 >= cap) {
                        cap *= 2;
                        char *next = (char *)realloc(lineBuf, cap);
                        if (!next) { free(lineBuf); exit(1); }
                        lineBuf = next;
                    }
                    lineBuf[len++] = (char)ch;
                }
                if (ch == EOF && len == 0) break;
                lineBuf[len] = '\0';

                NSData *data = [NSData dataWithBytes:lineBuf length:len];
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if (![obj isKindOfClass:[NSDictionary class]]) continue;
                NSDictionary *dict = (NSDictionary *)obj;
                NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";

                if ([cmd isEqualToString:@"quit"]) {
                    break;
                } else if ([cmd isEqualToString:@"stop"]) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [player stopImmediately];
                    });
                } else if ([cmd isEqualToString:@"play"]) {
                    NSString *b64 = [dict[@"base64"] isKindOfClass:[NSString class]] ? dict[@"base64"] : nil;
                    NSNumber *sr = [dict[@"sampleRate"] isKindOfClass:[NSNumber class]] ? dict[@"sampleRate"] : @(24000);
                    if (b64.length > 0) {
                        NSData *pcm = [[NSData alloc] initWithBase64EncodedString:b64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
                        double rate = sr.doubleValue;
                        dispatch_async(dispatch_get_main_queue(), ^{
                            [player enqueuePcm16Data:pcm sampleRate:rate];
                        });
                    }
                }
            }
            free(lineBuf);
            dispatch_async(dispatch_get_main_queue(), ^{
                CFRunLoopStop(CFRunLoopGetMain());
            });
        });

        CFRunLoopRun();
        return 0;
    }
}
