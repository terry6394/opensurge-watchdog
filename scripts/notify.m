#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSString *text = [NSString stringWithUTF8String:argv[1]];
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        BOOL setup = [text isEqualToString:@"--setup"];
        [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                             completionHandler:^(BOOL granted, NSError *error) {
            if (error || !granted || setup) exit(granted && !error ? 0 : 1);
            UNMutableNotificationContent *content = [UNMutableNotificationContent new];
            content.title = @"OpenSurge Watchdog";
            content.body = text;
            content.sound = [UNNotificationSound defaultSound];
            UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:[NSUUID UUID].UUIDString
                                                                                content:content trigger:nil];
            [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
                exit(error ? 1 : 0);
            }];
        }];
        [[NSRunLoop currentRunLoop] run];
    }
    return 1;
}
