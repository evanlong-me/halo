// Minimal zero-dependency macOS AVFoundation 16 kHz mono PCM16 WAV recorder for Halo.
// Usage: halo-mic <output.wav>
// Prints "READY\n" once recording begins; stops cleanly and flushes WAV on stdin EOF or "stop\n".

#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <signal.h>
#import <stdio.h>

static volatile sig_atomic_t g_shouldStop = 0;

static void handle_signal(int sig) {
    (void)sig;
    g_shouldStop = 1;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) {
            fprintf(stderr, "ERR:MISSING_OUTPUT_PATH\n");
            return 2;
        }

        signal(SIGTERM, handle_signal);
        signal(SIGINT, handle_signal);

        AVAuthorizationStatus auth = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (auth == AVAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block BOOL granted = NO;
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL ok) {
                granted = ok;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60 * NSEC_PER_SEC)));
            if (!granted) {
                fprintf(stdout, "ERR:MIC_DENIED\n");
                fflush(stdout);
                return 3;
            }
        } else if (auth != AVAuthorizationStatusAuthorized) {
            fprintf(stdout, "ERR:MIC_DENIED\n");
            fflush(stdout);
            return 3;
        }

        NSString *outPath = [NSString stringWithUTF8String:argv[1]];
        NSURL *url = [NSURL fileURLWithPath:outPath];

        NSDictionary *settings = @{
            AVFormatIDKey: @(kAudioFormatLinearPCM),
            AVSampleRateKey: @(16000.0),
            AVNumberOfChannelsKey: @(1),
            AVLinearPCMBitDepthKey: @(16),
            AVLinearPCMIsFloatKey: @NO,
            AVLinearPCMIsBigEndianKey: @NO,
        };

        NSError *err = nil;
        AVAudioRecorder *recorder = [[AVAudioRecorder alloc] initWithURL:url settings:settings error:&err];
        if (!recorder || err) {
            fprintf(stdout, "ERR:INIT_FAILED:%s\n", err.localizedDescription.UTF8String ?: "unknown");
            fflush(stdout);
            return 4;
        }

        if (![recorder prepareToRecord] || ![recorder record]) {
            fprintf(stdout, "ERR:RECORD_FAILED\n");
            fflush(stdout);
            return 5;
        }

        fprintf(stdout, "READY\n");
        fflush(stdout);

        char buf[128];
        while (!g_shouldStop && fgets(buf, sizeof(buf), stdin) != NULL) {
            if (strncmp(buf, "stop", 4) == 0) {
                break;
            }
        }

        [recorder stop];
        fprintf(stdout, "DONE\n");
        fflush(stdout);
        return 0;
    }
}
