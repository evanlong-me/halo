// Global listen-only CGEventTap Push-to-Talk & custom hotkey monitor daemon for Halo.
// Default hotkey: Right Option (keyCode 61, device mask 0x40), customizable to any
// single modifier (Left/Right Option, Fn, Right Cmd, etc.), modifier combo (Ctrl+Option),
// or regular key + modifiers (e.g. Ctrl+Option+Space, F5).
//
// Stdin (NDJSON):
//   {"cmd":"config","mode":"single_modifier"|"modifier_combo"|"key_combo","keyCode":61,"modifiers":0,"label":"Right Option"}
//   {"cmd":"capture_next"}
//   {"cmd":"cancel_capture"}
//   {"cmd":"quit"}
//
// Stdout (NDJSON):
//   {"event":"ready","active":true}
//   {"event":"pressed","timestampMs":...}
//   {"event":"released","timestampMs":...,"durationMs":...}
//   {"event":"captured","spec":{"mode":...,"keyCode":...,"modifiers":...,"label":...}}

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <stdio.h>

// Device-specific modifier masks from IOKit/hidsystem/IOLLEvent.h
static const uint64_t kDevMaskLControl = 0x00000001ULL;
static const uint64_t kDevMaskLShift   = 0x00000002ULL;
static const uint64_t kDevMaskRShift   = 0x00000004ULL;
static const uint64_t kDevMaskLCommand = 0x00000008ULL;
static const uint64_t kDevMaskRCommand = 0x00000010ULL;
static const uint64_t kDevMaskLOption  = 0x00000020ULL;
static const uint64_t kDevMaskROption  = 0x00000040ULL;
static const uint64_t kDevMaskRControl = 0x00002000ULL;

static const uint64_t kGroupModMask =
    kCGEventFlagMaskControl |
    kCGEventFlagMaskAlternate |
    kCGEventFlagMaskShift |
    kCGEventFlagMaskCommand |
    kCGEventFlagMaskSecondaryFn;

typedef NS_ENUM(NSInteger, HaloPttMode) {
    HaloPttModeSingleModifier = 0,
    HaloPttModeModifierCombo = 1,
    HaloPttModeKeyCombo = 2,
};

typedef struct {
    HaloPttMode mode;
    int keyCode;         // e.g. 61 for Right Option, 49 for Space, -1 for modifier_combo
    uint64_t modifiers;  // group modifier flags required
} HaloPttConfig;

static CFMachPortRef g_eventTap = NULL;
static HaloPttConfig g_config = {
    .mode = HaloPttModeSingleModifier,
    .keyCode = 61, // Right Option default
    .modifiers = 0,
};
static BOOL g_isPressed = NO;
static NSTimeInterval g_pressedAt = 0.0;

// Interactive hotkey recording state
static BOOL g_capturing = NO;
static int g_capLastModKeyCode = -1;
static uint64_t g_capPeakGroupMods = 0;
static int g_capPeakModCount = 0;

static void emitJson(NSDictionary *dict) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    if (!data) return;
    fwrite(data.bytes, 1, data.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
}

static BOOL isModifierKeyCode(int keyCode) {
    switch (keyCode) {
        case 54: // Right Command
        case 55: // Left Command
        case 56: // Left Shift
        case 58: // Left Option
        case 59: // Left Control
        case 60: // Right Shift
        case 61: // Right Option
        case 62: // Right Control
        case 63: // Fn / Globe
            return YES;
        default:
            return NO;
    }
}

static uint64_t groupFlagForSingleModifierKeyCode(int keyCode) {
    switch (keyCode) {
        case 54: case 55: return kCGEventFlagMaskCommand;
        case 56: case 60: return kCGEventFlagMaskShift;
        case 58: case 61: return kCGEventFlagMaskAlternate;
        case 59: case 62: return kCGEventFlagMaskControl;
        case 63: return kCGEventFlagMaskSecondaryFn;
        default: return 0;
    }
}

static uint64_t deviceFlagForSingleModifierKeyCode(int keyCode) {
    switch (keyCode) {
        case 54: return kDevMaskRCommand;
        case 55: return kDevMaskLCommand;
        case 56: return kDevMaskLShift;
        case 58: return kDevMaskLOption;
        case 59: return kDevMaskLControl;
        case 60: return kDevMaskRShift;
        case 61: return kDevMaskROption;
        case 62: return kDevMaskRControl;
        default: return 0;
    }
}

static NSString *labelForKeyCode(int keyCode) {
    switch (keyCode) {
        case 54: return @"右侧 Command";
        case 55: return @"左侧 Command";
        case 56: return @"左侧 Shift";
        case 58: return @"左侧 Option";
        case 59: return @"左侧 Control";
        case 60: return @"右侧 Shift";
        case 61: return @"右侧 Option";
        case 62: return @"右侧 Control";
        case 63: return @"Fn";
        case 49: return @"Space";
        case 36: return @"Return";
        case 48: return @"Tab";
        case 51: return @"Delete";
        case 53: return @"Esc";
        case 122: return @"F1";
        case 120: return @"F2";
        case 99:  return @"F3";
        case 118: return @"F4";
        case 96:  return @"F5";
        case 97:  return @"F6";
        case 98:  return @"F7";
        case 100: return @"F8";
        case 101: return @"F9";
        case 109: return @"F10";
        case 103: return @"F11";
        case 111: return @"F12";
        case 0: return @"A"; case 1: return @"S"; case 2: return @"D"; case 3: return @"F";
        case 4: return @"H"; case 5: return @"G"; case 6: return @"Z"; case 7: return @"X";
        case 8: return @"C"; case 9: return @"V"; case 11: return @"B"; case 12: return @"Q";
        case 13: return @"W"; case 14: return @"E"; case 15: return @"R"; case 16: return @"Y";
        case 17: return @"T"; case 18: return @"1"; case 19: return @"2"; case 20: return @"3";
        case 21: return @"4"; case 22: return @"6"; case 23: return @"5"; case 24: return @"=";
        case 25: return @"9"; case 26: return @"7"; case 27: return @"-"; case 28: return @"8";
        case 29: return @"0"; case 30: return @"]"; case 31: return @"O"; case 32: return @"U";
        case 33: return @"["; case 34: return @"I"; case 35: return @"P"; case 37: return @"L";
        case 38: return @"J"; case 39: return @"'"; case 40: return @"K"; case 41: return @";";
        case 42: return @"\\"; case 43: return @","; case 44: return @"/"; case 45: return @"N";
        case 46: return @"M"; case 47: return @"."; case 50: return @"`";
        default: return [NSString stringWithFormat:@"Key#%d", keyCode];
    }
}

static NSString *labelForModifierMask(uint64_t mods) {
    NSMutableArray<NSString *> *parts = [NSMutableArray array];
    if (mods & kCGEventFlagMaskSecondaryFn) [parts addObject:@"Fn"];
    if (mods & kCGEventFlagMaskControl)     [parts addObject:@"Ctrl"];
    if (mods & kCGEventFlagMaskAlternate)   [parts addObject:@"Option"];
    if (mods & kCGEventFlagMaskShift)       [parts addObject:@"Shift"];
    if (mods & kCGEventFlagMaskCommand)     [parts addObject:@"Cmd"];
    return [parts componentsJoinedByString:@" + "];
}

static int countModifierBits(uint64_t mods) {
    int c = 0;
    if (mods & kCGEventFlagMaskControl)     c++;
    if (mods & kCGEventFlagMaskAlternate)   c++;
    if (mods & kCGEventFlagMaskShift)       c++;
    if (mods & kCGEventFlagMaskCommand)     c++;
    if (mods & kCGEventFlagMaskSecondaryFn) c++;
    return c;
}

static BOOL isSingleModifierActive(int targetKeyCode, uint64_t rawFlags) {
    uint64_t groupFlag = groupFlagForSingleModifierKeyCode(targetKeyCode);
    if (groupFlag == 0) return NO;
    if ((rawFlags & groupFlag) == 0) return NO;

    // Fn has no separate L/R device mask
    if (targetKeyCode == 63) return YES;

    uint64_t devFlag = deviceFlagForSingleModifierKeyCode(targetKeyCode);
    // Check device-specific bit when available; some virtual keyboards omit low device bits
    uint64_t lowBits = rawFlags & 0xFFFFULL;
    if (lowBits != 0 && devFlag != 0) {
        return (rawFlags & devFlag) != 0;
    }
    return YES;
}

static void handleCaptureEvent(CGEventType type, int keyCode, uint64_t rawFlags) {
    uint64_t groupMods = rawFlags & kGroupModMask;

    if (type == kCGEventKeyDown) {
        if (keyCode == 53 && groupMods == 0) {
            // Esc cancels capture cleanly
            g_capturing = NO;
            g_capLastModKeyCode = -1;
            g_capPeakGroupMods = 0;
            g_capPeakModCount = 0;
            emitJson(@{ @"event": @"capture_cancelled" });
            return;
        }
        if (isModifierKeyCode(keyCode)) return;

        NSString *keyLabel = labelForKeyCode(keyCode);
        NSString *modLabel = labelForModifierMask(groupMods);
        NSString *fullLabel = modLabel.length > 0
            ? [NSString stringWithFormat:@"%@ + %@", modLabel, keyLabel]
            : keyLabel;

        g_config.mode = HaloPttModeKeyCombo;
        g_config.keyCode = keyCode;
        g_config.modifiers = groupMods;
        g_capturing = NO;
        g_capLastModKeyCode = -1;
        g_capPeakGroupMods = 0;
        g_capPeakModCount = 0;

        emitJson(@{
            @"event": @"captured",
            @"spec": @{
                @"mode": @"key_combo",
                @"keyCode": @(keyCode),
                @"modifiers": @(groupMods),
                @"label": fullLabel,
            },
        });
        return;
    }

    if (type == kCGEventFlagsChanged) {
        int curCount = countModifierBits(groupMods);
        if (curCount > 0) {
            if (curCount >= g_capPeakModCount) {
                g_capPeakModCount = curCount;
                g_capPeakGroupMods = groupMods;
            }
            if (isModifierKeyCode(keyCode)) {
                g_capLastModKeyCode = keyCode;
            }
        } else if (g_capPeakModCount > 0) {
            // All modifiers released -> commit either single_modifier or modifier_combo
            if (g_capPeakModCount == 1 && g_capLastModKeyCode >= 0) {
                NSString *lbl = labelForKeyCode(g_capLastModKeyCode);
                g_config.mode = HaloPttModeSingleModifier;
                g_config.keyCode = g_capLastModKeyCode;
                g_config.modifiers = 0;
                emitJson(@{
                    @"event": @"captured",
                    @"spec": @{
                        @"mode": @"single_modifier",
                        @"keyCode": @(g_capLastModKeyCode),
                        @"modifiers": @(0),
                        @"label": lbl,
                    },
                });
            } else {
                NSString *lbl = labelForModifierMask(g_capPeakGroupMods);
                g_config.mode = HaloPttModeModifierCombo;
                g_config.keyCode = -1;
                g_config.modifiers = g_capPeakGroupMods;
                emitJson(@{
                    @"event": @"captured",
                    @"spec": @{
                        @"mode": @"modifier_combo",
                        @"keyCode": @(-1),
                        @"modifiers": @(g_capPeakGroupMods),
                        @"label": lbl,
                    },
                });
            }
            g_capturing = NO;
            g_capLastModKeyCode = -1;
            g_capPeakGroupMods = 0;
            g_capPeakModCount = 0;
        }
    }
}

static CGEventRef eventTapCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *refcon) {
    (void)proxy;
    (void)refcon;

    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        if (g_eventTap) {
            CGEventTapEnable(g_eventTap, true);
        }
        return event;
    }

    int keyCode = (int)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
    uint64_t rawFlags = (uint64_t)CGEventGetFlags(event);

    if (g_capturing) {
        handleCaptureEvent(type, keyCode, rawFlags);
        return event;
    }

    NSTimeInterval now = [NSDate date].timeIntervalSince1970;
    BOOL nextPressed = g_isPressed;

    if (g_config.mode == HaloPttModeSingleModifier) {
        if (type == kCGEventFlagsChanged) {
            BOOL targetDown = isSingleModifierActive(g_config.keyCode, rawFlags);
            // If user presses another non-modifier key while holding single modifier (e.g. Option+C),
            // ignore as a shortcut only if not already speaking; keep press tracking clean.
            if (!g_isPressed && targetDown && keyCode == g_config.keyCode) {
                nextPressed = YES;
            } else if (g_isPressed && !targetDown) {
                nextPressed = NO;
            }
        }
    } else if (g_config.mode == HaloPttModeModifierCombo) {
        if (type == kCGEventFlagsChanged) {
            uint64_t groupMods = rawFlags & kGroupModMask;
            BOOL match = (g_config.modifiers != 0) && ((groupMods & g_config.modifiers) == g_config.modifiers);
            if (!g_isPressed && match) {
                nextPressed = YES;
            } else if (g_isPressed && !match) {
                nextPressed = NO;
            }
        }
    } else if (g_config.mode == HaloPttModeKeyCombo) {
        if (type == kCGEventKeyDown && keyCode == g_config.keyCode) {
            int64_t isRepeat = CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat);
            uint64_t groupMods = rawFlags & kGroupModMask;
            BOOL modsMatch = (groupMods & g_config.modifiers) == g_config.modifiers;
            if (!g_isPressed && !isRepeat && modsMatch) {
                nextPressed = YES;
            }
        } else if (type == kCGEventKeyUp && keyCode == g_config.keyCode) {
            if (g_isPressed) {
                nextPressed = NO;
            }
        }
    }

    if (nextPressed && !g_isPressed) {
        g_isPressed = YES;
        g_pressedAt = now;
        emitJson(@{
            @"event": @"pressed",
            @"timestampMs": @((long long)(now * 1000.0)),
        });
    } else if (!nextPressed && g_isPressed) {
        g_isPressed = NO;
        long long durMs = (long long)((now - g_pressedAt) * 1000.0);
        if (durMs < 0) durMs = 0;
        emitJson(@{
            @"event": @"released",
            @"timestampMs": @((long long)(now * 1000.0)),
            @"durationMs": @(durMs),
        });
    }

    return event;
}

static void applyConfigDict(NSDictionary *dict) {
    NSString *modeStr = [dict[@"mode"] isKindOfClass:[NSString class]] ? dict[@"mode"] : @"single_modifier";
    NSNumber *kc = [dict[@"keyCode"] isKindOfClass:[NSNumber class]] ? dict[@"keyCode"] : @(61);
    NSNumber *mods = [dict[@"modifiers"] isKindOfClass:[NSNumber class]] ? dict[@"modifiers"] : @(0);

    if ([modeStr isEqualToString:@"modifier_combo"]) {
        g_config.mode = HaloPttModeModifierCombo;
        g_config.keyCode = -1;
        g_config.modifiers = mods.unsignedLongLongValue;
    } else if ([modeStr isEqualToString:@"key_combo"]) {
        g_config.mode = HaloPttModeKeyCombo;
        g_config.keyCode = kc.intValue;
        g_config.modifiers = mods.unsignedLongLongValue;
    } else {
        g_config.mode = HaloPttModeSingleModifier;
        g_config.keyCode = kc.intValue;
        g_config.modifiers = 0;
    }
    g_isPressed = NO;
}

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        CGEventMask mask = CGEventMaskBit(kCGEventFlagsChanged) |
                           CGEventMaskBit(kCGEventKeyDown) |
                           CGEventMaskBit(kCGEventKeyUp);

        g_eventTap = CGEventTapCreate(
            kCGSessionEventTap,
            kCGHeadInsertEventTap,
            kCGEventTapOptionListenOnly,
            mask,
            eventTapCallback,
            NULL
        );

        if (!g_eventTap) {
            emitJson(@{ @"event": @"ready", @"active": @NO, @"error": @"tap_create_failed" });
            return 2;
        }

        CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, g_eventTap, 0);
        if (!source) {
            CFMachPortInvalidate(g_eventTap);
            emitJson(@{ @"event": @"ready", @"active": @NO, @"error": @"runloop_source_failed" });
            return 3;
        }

        CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(g_eventTap, true);
        emitJson(@{ @"event": @"ready", @"active": @YES });

        // Read stdin NDJSON commands on a background thread
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char buf[2048];
            while (fgets(buf, sizeof(buf), stdin) != NULL) {
                NSData *data = [NSData dataWithBytes:buf length:strlen(buf)];
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if (![obj isKindOfClass:[NSDictionary class]]) continue;
                NSDictionary *dict = (NSDictionary *)obj;
                NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
                dispatch_async(dispatch_get_main_queue(), ^{
                    if ([cmd isEqualToString:@"config"]) {
                        applyConfigDict(dict);
                    } else if ([cmd isEqualToString:@"capture_next"]) {
                        g_capturing = YES;
                        g_capLastModKeyCode = -1;
                        g_capPeakGroupMods = 0;
                        g_capPeakModCount = 0;
                    } else if ([cmd isEqualToString:@"cancel_capture"]) {
                        g_capturing = NO;
                    } else if ([cmd isEqualToString:@"quit"]) {
                        CFRunLoopStop(CFRunLoopGetMain());
                    }
                });
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                CFRunLoopStop(CFRunLoopGetMain());
            });
        });

        CFRunLoopRun();

        CFRunLoopRemoveSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
        CFRelease(source);
        CFMachPortInvalidate(g_eventTap);
        CFRelease(g_eventTap);
        return 0;
    }
}
