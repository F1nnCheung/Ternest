#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>
#import <Security/Security.h>
#import <sys/stat.h>
#import <sys/acl.h>
#import <sys/ioctl.h>
#import <sys/wait.h>
#import <util.h>
#import <signal.h>
#import <unistd.h>
#import <arpa/inet.h>

static NSString * const serviceName = @"io.github.F1nnCheung.Ternest.vpn";
static NSString * const bridgeIdentifier = @"io.github.F1nnCheung.Ternest.vpn.bridge";
static NSString * const daemonIdentifier = @"io.github.F1nnCheung.Ternest.vpn.helper";
static dispatch_queue_t sessionQueue;
static BOOL shuttingDown;
static BOOL removingService;

@protocol TernestVPNEvents
- (void)event:(NSData *)data;
@end

@protocol TernestVPNService
- (void)request:(NSData *)data reply:(void (^)(NSData *))reply;
@end

static NSData *encode(NSDictionary *value) {
    return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
}

static NSDictionary *decode(NSData *data) {
    if (data.length > 1100000) return nil;
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [value isKindOfClass:NSDictionary.class] ? value : nil;
}

static NSDictionary *failure(NSString *message) {
    return @{ @"ok": @NO, @"error": message };
}

static NSString *base64(NSString *value) {
    return [[value dataUsingEncoding:NSUTF8StringEncoding] base64EncodedStringWithOptions:0];
}

static NSDictionary *signingInfo(NSURL *url) {
    SecStaticCodeRef code = NULL;
    CFDictionaryRef information = NULL;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)url, kSecCSDefaultFlags, &code) != errSecSuccess) return @{};
    SecCodeCopySigningInformation(code, kSecCSSigningInformation, &information);
    CFRelease(code);
    return information ? CFBridgingRelease(information) : @{};
}

static NSString *requirement(NSString *identifier, NSString *team) {
    return [NSString stringWithFormat:@"anchor apple generic and identifier \"%@\" and certificate leaf[subject.OU] = \"%@\"", identifier, team];
}

static BOOL validSignature(NSURL *url, NSString *identifier, NSString *team) {
    SecStaticCodeRef code = NULL;
    SecRequirementRef rule = NULL;
    BOOL valid = SecStaticCodeCreateWithPath((__bridge CFURLRef)url, kSecCSDefaultFlags, &code) == errSecSuccess
        && SecRequirementCreateWithString((__bridge CFStringRef)requirement(identifier, team), kSecCSDefaultFlags, &rule) == errSecSuccess
        && SecStaticCodeCheckValidity(code, kSecCSStrictValidate | kSecCSCheckAllArchitectures, rule) == errSecSuccess;
    if (rule) CFRelease(rule);
    if (code) CFRelease(code);
    return valid;
}

static BOOL trustedParent(NSString *team) {
    SecCodeRef parent = NULL;
    SecRequirementRef rule = NULL;
    NSDictionary *attributes = @{ (__bridge NSString *)kSecGuestAttributePid: @(getppid()) };
    BOOL valid = SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, kSecCSDefaultFlags, &parent) == errSecSuccess
        && SecRequirementCreateWithString((__bridge CFStringRef)requirement(@"io.github.F1nnCheung.Ternest", team), kSecCSDefaultFlags, &rule) == errSecSuccess
        && SecCodeCheckValidity(parent, kSecCSStrictValidate, rule) == errSecSuccess;
    if (parent) CFRelease(parent);
    if (rule) CFRelease(rule);
    return valid && validSignature([NSURL fileURLWithPath:@"/Applications/Ternest.app"], @"io.github.F1nnCheung.Ternest", team);
}

static BOOL protectedPath(NSString *path) {
    NSString *current = path.stringByResolvingSymlinksInPath;
    while (current.length > 1) {
        struct stat status;
        if (lstat(current.fileSystemRepresentation, &status) != 0 || status.st_uid != 0 || (status.st_mode & 0022) || S_ISLNK(status.st_mode)) return NO;
        acl_t acl = acl_get_file(current.fileSystemRepresentation, ACL_TYPE_EXTENDED);
        if (acl) {
            acl_entry_t entry;
            BOOL extended = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry) == 0;
            acl_free(acl);
            if (extended) return NO;
        }
        current = current.stringByDeletingLastPathComponent;
    }
    return YES;
}

static NSArray<NSString *> *engineDirectories(void) {
    return @[@"/Library/Application Support/Ternest/Engines/sbin", @"/Library/Application Support/Ternest/Engines/bin", @"/opt/homebrew/sbin", @"/opt/homebrew/bin", @"/usr/local/sbin", @"/usr/local/bin", @"/opt/local/sbin", @"/opt/local/bin"];
}

static NSString *findEngine(NSString *name) {
    for (NSString *directory in engineDirectories()) {
        NSString *candidate = [directory stringByAppendingPathComponent:name];
        if ([NSFileManager.defaultManager isExecutableFileAtPath:candidate]) return candidate.stringByResolvingSymlinksInPath;
    }
    return nil;
}

static BOOL trustedBinary(NSString *path, NSMutableSet<NSString *> *visited) {
    if (!path || !protectedPath(path)) return NO;
    if ([visited containsObject:path]) return YES;
    if (visited.count >= 128) return NO;
    [visited addObject:path];
    NSTask *inspect = [NSTask new];
    inspect.executableURL = [NSURL fileURLWithPath:@"/usr/bin/otool"];
    inspect.arguments = @[@"-L", path];
    NSPipe *output = NSPipe.pipe;
    inspect.standardOutput = output;
    inspect.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![inspect launchAndReturnError:nil]) return NO;
    NSData *data = [output.fileHandleForReading readDataToEndOfFile];
    [inspect waitUntilExit];
    if (inspect.terminationStatus != 0 || data.length > 131072) return NO;
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    for (NSString *line in [text componentsSeparatedByString:@"\n"]) {
        if (![line hasPrefix:@"\t"]) continue;
        NSString *dependency = [[line substringFromIndex:1] componentsSeparatedByString:@" (compatibility version"].firstObject;
        if ([dependency hasPrefix:@"/System/Library/"] || [dependency hasPrefix:@"/usr/lib/"]) continue;
        if ([dependency hasPrefix:@"@loader_path/"]) dependency = [path.stringByDeletingLastPathComponent stringByAppendingPathComponent:[dependency substringFromIndex:13]];
        if (![dependency hasPrefix:@"/"] || !trustedBinary(dependency.stringByResolvingSymlinksInPath, visited)) return NO;
    }
    return YES;
}

static BOOL numericValue(NSString *value, NSInteger minimum, NSInteger maximum) {
    return [value rangeOfString:@"^[0-9]+$" options:NSRegularExpressionSearch].location != NSNotFound && value.longLongValue >= minimum && value.longLongValue <= maximum;
}

static BOOL addressList(NSString *value, BOOL dns) {
    NSArray *entries = [value componentsSeparatedByString:@","];
    if (entries.count > 128) return NO;
    for (NSString *entry in entries) {
        NSArray *parts = [[entry stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet] componentsSeparatedByString:@"/"];
        struct in6_addr address;
        NSString *host = parts.firstObject;
        BOOL ipv4 = inet_pton(AF_INET, host.UTF8String, &address) == 1;
        if (!ipv4 && inet_pton(AF_INET6, host.UTF8String, &address) != 1) return NO;
        if (dns ? parts.count != 1 : parts.count != 2 || !numericValue(parts[1], 0, ipv4 ? 32 : 128)) return NO;
    }
    return YES;
}

static BOOL validConfiguration(NSString *protocol, NSString *configuration) {
    if (![configuration isKindOfClass:NSString.class] || [configuration lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 1048576) return NO;
    NSMutableCharacterSet *forbidden = NSCharacterSet.controlCharacterSet.mutableCopy;
    [forbidden removeCharactersInString:@"\r\n\t"];
    if ([configuration rangeOfCharacterFromSet:forbidden].location != NSNotFound) return NO;
    if ([protocol isEqual:@"wireguard"]) {
        NSSet *keys = [NSSet setWithArray:@[@"PrivateKey", @"Address", @"DNS", @"MTU", @"ListenPort", @"Table", @"PublicKey", @"PresharedKey", @"AllowedIPs", @"Endpoint", @"PersistentKeepalive"]];
        BOOL interface = NO;
        BOOL peer = NO;
        for (NSString *raw in [configuration componentsSeparatedByString:@"\n"]) {
            NSString *line = [raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if (!line.length) continue;
            if ([line isEqual:@"[Interface]"]) { if (interface) return NO; interface = YES; continue; }
            if ([line isEqual:@"[Peer]"]) { if (!interface) return NO; peer = YES; continue; }
            NSRange equals = [line rangeOfString:@"="];
            if (!interface || equals.location == NSNotFound) return NO;
            NSString *key = [[line substringToIndex:equals.location] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            NSString *value = [[line substringFromIndex:equals.location + 1] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            if (![keys containsObject:key] || !value.length) return NO;
            NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=.:,- []_"];
            if ([value rangeOfCharacterFromSet:allowed.invertedSet].location != NSNotFound) return NO;
            if ([key isEqual:@"Table"] && ![@[@"auto", @"off"] containsObject:value]) return NO;
            if ([@[@"Address", @"AllowedIPs", @"DNS"] containsObject:key] && !addressList(value, [key isEqual:@"DNS"])) return NO;
            if ([@[@"PrivateKey", @"PublicKey", @"PresharedKey"] containsObject:key] && ([value rangeOfString:@"^[A-Za-z0-9+/]{43}=$" options:NSRegularExpressionSearch].location == NSNotFound || [[NSData alloc] initWithBase64EncodedString:value options:0].length != 32)) return NO;
            if ([key isEqual:@"MTU"] && !numericValue(value, 576, 9000)) return NO;
            if ([@[@"ListenPort", @"PersistentKeepalive"] containsObject:key] && !numericValue(value, 0, 65535)) return NO;
            if ([key isEqual:@"Endpoint"]) {
                NSRange colon = [value rangeOfString:@":" options:NSBackwardsSearch];
                if (colon.location == NSNotFound || !numericValue([value substringFromIndex:colon.location + 1], 1, 65535)) return NO;
                NSString *host = [value substringToIndex:colon.location];
                if ([host rangeOfString:@"^(\\[[a-fA-F0-9:]+\\]|[a-zA-Z0-9.-]+)$" options:NSRegularExpressionSearch].location == NSNotFound) return NO;
            }
        }
        return interface && peer;
    }
    if (![protocol isEqual:@"ovpn"]) return NO;
    NSSet *allowed = [NSSet setWithArray:@[@"client", @"dev", @"proto", @"remote", @"nobind", @"persist-key", @"persist-tun", @"remote-random", @"remote-random-hostname", @"auth-nocache", @"pull", @"float", @"tls-client", @"persist-remote-ip", @"mute-replay-warnings", @"resolv-retry", @"remote-cert-tls", @"verify-x509-name", @"cipher", @"data-ciphers", @"data-ciphers-fallback", @"auth", @"tls-cipher", @"tls-ciphersuites", @"tls-version-min", @"tls-version-max", @"key-direction", @"reneg-sec", @"ping", @"ping-restart", @"connect-retry", @"connect-retry-max", @"connect-timeout", @"sndbuf", @"rcvbuf", @"route", @"route-ipv6", @"redirect-gateway", @"dhcp-option", @"verb", @"auth-user-pass", @"explicit-exit-notify", @"tun-mtu", @"mssfix", @"script-security", @"auth-retry", @"mute", @"allow-compression"]];
    NSSet *blocks = [NSSet setWithArray:@[@"ca", @"cert", @"key", @"tls-auth", @"tls-crypt", @"tls-crypt-v2"]];
    NSString *block = nil;
    BOOL client = NO, tun = NO, server = NO;
    for (NSString *raw in [configuration componentsSeparatedByString:@"\n"]) {
        NSString *line = [raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (!line.length) continue;
        if (block) { if ([line isEqual:[NSString stringWithFormat:@"</%@>", block]]) block = nil; continue; }
        if ([line hasPrefix:@"<"] && [line hasSuffix:@">"]) {
            NSString *name = [line substringWithRange:NSMakeRange(1, line.length - 2)];
            if (![blocks containsObject:name]) return NO;
            block = name; continue;
        }
        NSArray *tokens = [[line componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceCharacterSet] filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"length > 0"]];
        NSString *directive = tokens.firstObject;
        if (![allowed containsObject:directive]) return NO;
        if ([directive isEqual:@"client"]) client = tokens.count == 1;
        if ([directive isEqual:@"dev"]) { if (![line isEqual:@"dev tun"]) return NO; tun = YES; }
        if ([directive isEqual:@"remote-cert-tls"]) { if (![line isEqual:@"remote-cert-tls server"]) return NO; server = YES; }
        if ([directive isEqual:@"auth-user-pass"] && tokens.count != 1) return NO;
        if ([directive isEqual:@"script-security"] && ![line isEqual:@"script-security 1"]) return NO;
        if ([directive isEqual:@"allow-compression"] && ![line isEqual:@"allow-compression no"]) return NO;
    }
    return !block && client && tun && server;
}

@interface VPNSession : NSObject
@property NSXPCConnection *connection;
@property NSFileHandle *terminal;
@property NSString *directory;
@property NSString *marker;
@property pid_t child;
@property BOOL stopping;
@property uid_t owner;
@property BOOL wireguard;
@property NSString *phase;
@property NSArray<NSString *> *arguments;
@property NSArray<NSString *> *environment;
- (void)stop;
@end

static VPNSession *activeSession;

@implementation VPNSession
- (void)emit:(NSDictionary *)event {
    [(id<TernestVPNEvents>)[self.connection remoteObjectProxyWithErrorHandler:^(NSError *error) {}] event:encode(event)];
}
- (void)stop {
    self.stopping = YES;
    if (self.child <= 0) {
        if ([self.phase isEqual:@"files"]) [self finish:0];
        else if (self.wireguard) [self startCleanup];
        return;
    }
    @try { [self.terminal writeData:[NSData dataWithBytes:"\003" length:1]]; } @catch (NSException *exception) {}
}
- (void)startCleanup {
    self.phase = @"down";
    NSMutableArray *arguments = self.arguments.mutableCopy;
    arguments[2] = @"down";
    NSDictionary *result = [self launchArguments:arguments environment:self.environment];
    if (![result[@"ok"] boolValue]) [self emit:@{ @"type": @"data", @"data": base64([NSString stringWithFormat:@"\n%@_CLEANUP_FAILED\n", self.marker]) }];
}
- (void)engineExited:(int)status {
    self.terminal.readabilityHandler = nil;
    [self.terminal closeFile]; self.terminal = nil; self.child = 0;
    if (!self.wireguard) { [self finish:status]; return; }
    if ([self.phase isEqual:@"up"]) {
        if (self.stopping || status != 0) { self.stopping = YES; [self startCleanup]; return; }
        self.phase = @"ready";
        [self emit:@{ @"type": @"data", @"data": base64([NSString stringWithFormat:@"\n%@_READY\n", self.marker]) }];
    } else if (status == 0) [self finish:0];
    else [self emit:@{ @"type": @"data", @"data": base64([NSString stringWithFormat:@"\n%@_CLEANUP_FAILED\n", self.marker]) }];
}
- (void)finish:(int)status {
    self.terminal.readabilityHandler = nil;
    [self.terminal closeFile];
    self.terminal = nil;
    self.child = 0;
    self.phase = @"files";
    NSError *error = nil;
    [NSFileManager.defaultManager removeItemAtPath:self.directory error:&error];
    if (error && [NSFileManager.defaultManager fileExistsAtPath:self.directory]) {
        [self emit:@{ @"type": @"data", @"data": base64([NSString stringWithFormat:@"\n%@_CLEANUP_FAILED\n", self.marker]) }];
        return;
    }
    [self emit:@{ @"type": @"exit", @"exitCode": @(status), @"cleanup": @YES }];
    if (activeSession == self) activeSession = nil;
    if (shuttingDown) exit(0);
}
- (NSDictionary *)start:(NSDictionary *)message {
    if (activeSession || shuttingDown || removingService) return failure(@"A VPN session is active or the system helper is being removed.");
    NSString *protocol = message[@"protocol"];
    NSString *config = message[@"config"];
    if (!validConfiguration(protocol, config)) return failure(@"VPN configuration rejected by the system helper.");
    NSString *team = signingInfo(NSBundle.mainBundle.bundleURL)[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
    if (!validSignature(NSBundle.mainBundle.bundleURL, daemonIdentifier, team)) return failure(@"VPN helper signature is invalid.");
    BOOL wireguard = [protocol isEqual:@"wireguard"];
    self.wireguard = wireguard; self.phase = @"up";
    NSMutableArray *command = NSMutableArray.array;
    NSMutableArray *directories = NSMutableArray.array;
    for (NSString *name in wireguard ? @[@"bash", @"wg-quick", @"wg", @"wireguard-go"] : @[@"openvpn"]) {
        NSString *engine = findEngine(name);
        BOOL trusted = [name isEqual:@"wg-quick"] ? engine && protectedPath(engine) : trustedBinary(engine, NSMutableSet.set);
        if (!trusted) return failure(@"The VPN engine and its libraries must be installed in root-protected directories. See the macOS helper setup guide.");
        [command addObject:engine];
        if (![directories containsObject:engine.stringByDeletingLastPathComponent]) [directories addObject:engine.stringByDeletingLastPathComponent];
    }
    char template[] = "/private/var/run/ternest-vpn.XXXXXX";
    char *created = mkdtemp(template);
    if (!created) return failure(@"Could not create a protected VPN session directory.");
    self.directory = @(created);
    NSString *filename = [self.directory stringByAppendingPathComponent:wireguard ? @"tnwg.conf" : @"client.conf"];
    NSError *error = nil;
    if (![config writeToFile:filename atomically:NO encoding:NSUTF8StringEncoding error:&error] || chmod(filename.fileSystemRepresentation, 0600) != 0) {
        [NSFileManager.defaultManager removeItemAtPath:self.directory error:nil];
        return failure(@"Could not write the protected VPN configuration.");
    }
    NSString *marker = message[@"marker"];
    if (![marker isKindOfClass:NSString.class] || [marker rangeOfString:@"^TERNEST_[a-f0-9]{32}$" options:NSRegularExpressionSearch].location == NSNotFound) {
        [NSFileManager.defaultManager removeItemAtPath:self.directory error:nil];
        return failure(@"Invalid VPN session marker.");
    }
    self.marker = marker;
    NSArray *arguments;
    if (wireguard) {
        arguments = @[command[0], command[1], @"up", filename];
    } else arguments = @[command[0], @"--config", filename];
    [directories addObjectsFromArray:@[@"/usr/bin", @"/bin", @"/usr/sbin", @"/sbin"]];
    for (NSString *directory in directories) if (!protectedPath(directory)) {
        [NSFileManager.defaultManager removeItemAtPath:self.directory error:nil];
        return failure(@"The VPN engine search path is not root-protected.");
    }
    NSMutableArray *environment = [NSMutableArray arrayWithArray:@[[NSString stringWithFormat:@"PATH=%@", [directories componentsJoinedByString:@":"]], @"HOME=/var/root", @"TERM=xterm-256color", @"LANG=en_US.UTF-8"]];
    if (wireguard) [environment addObject:[@"WG_QUICK_USERSPACE_IMPLEMENTATION=" stringByAppendingString:command[3]]];
    self.arguments = arguments; self.environment = environment;
    NSDictionary *result = [self launchArguments:arguments environment:environment];
    if (![result[@"ok"] boolValue]) [NSFileManager.defaultManager removeItemAtPath:self.directory error:nil];
    return result;
}
- (NSDictionary *)launchArguments:(NSArray<NSString *> *)arguments environment:(NSArray<NSString *> *)environment {
    char **argv = calloc(arguments.count + 1, sizeof(char *));
    char **envp = calloc(environment.count + 1, sizeof(char *));
    for (NSUInteger index = 0; index < arguments.count; index++) argv[index] = strdup([arguments[index] UTF8String]);
    for (NSUInteger index = 0; index < environment.count; index++) envp[index] = strdup([environment[index] UTF8String]);
    int master = -1, slave = -1;
    pid_t process = -1;
    const char *workingDirectory = self.directory.fileSystemRepresentation;
    if (openpty(&master, &slave, NULL, NULL, NULL) == 0) process = fork();
    if (process == 0) {
        close(master); setsid(); ioctl(slave, TIOCSCTTY, 0);
        dup2(slave, STDIN_FILENO); dup2(slave, STDOUT_FILENO); dup2(slave, STDERR_FILENO);
        if (slave > STDERR_FILENO) close(slave);
        chdir(workingDirectory); setgid(0); setuid(0);
        execve(argv[0], argv, envp); _exit(127);
    }
    for (NSUInteger index = 0; index < arguments.count; index++) free(argv[index]);
    for (NSUInteger index = 0; index < environment.count; index++) free(envp[index]);
    free(argv); free(envp);
    if (slave >= 0) close(slave);
    if (process < 0) {
        if (master >= 0) close(master);
        return failure(@"Could not start the VPN engine.");
    }
    self.child = process; activeSession = self;
    self.terminal = [[NSFileHandle alloc] initWithFileDescriptor:master closeOnDealloc:YES];
    __weak VPNSession *weakSession = self;
    self.terminal.readabilityHandler = ^(NSFileHandle *handle) {
        char buffer[8192];
        ssize_t length = read(handle.fileDescriptor, buffer, sizeof(buffer));
        if (length <= 0) { handle.readabilityHandler = nil; return; }
        NSData *bytes = [NSData dataWithBytes:buffer length:(NSUInteger)length];
        dispatch_async(sessionQueue, ^{ [weakSession emit:@{ @"type": @"data", @"data": [bytes base64EncodedStringWithOptions:0] }]; });
    };
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        int result = 0;
        while (waitpid(process, &result, 0) < 0 && errno == EINTR) {}
        dispatch_async(sessionQueue, ^{ [self engineExited:WIFEXITED(result) ? WEXITSTATUS(result) : 1]; });
    });
    return @{ @"ok": @YES, @"marker": self.marker };
}
- (void)request:(NSData *)data reply:(void (^)(NSData *))reply {
    dispatch_async(sessionQueue, ^{
        NSDictionary *message = decode(data);
        NSString *action = message[@"type"];
        if ([action isEqual:@"start"]) { reply(encode([self start:message])); return; }
        if ([action isEqual:@"ping"]) { reply(encode(@{ @"ok": @YES, @"active": @(activeSession != nil) })); return; }
        if ([action isEqual:@"prepare-removal"]) {
            removingService = activeSession == nil;
            if (removingService) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC), sessionQueue, ^{ removingService = NO; });
            reply(encode(@{ @"ok": @YES, @"active": @(activeSession != nil) })); return;
        }
        if ([action isEqual:@"recover"]) {
            if (!activeSession) { reply(encode(@{ @"ok": @YES, @"stopped": @YES })); return; }
            if (activeSession.owner != self.owner) { reply(encode(failure(@"VPN session belongs to another user."))); return; }
            activeSession.connection = self.connection;
            [activeSession stop]; reply(encode(@{ @"ok": @YES })); return;
        }
        VPNSession *target = activeSession;
        if (target.connection != self.connection || target.owner != self.owner) { reply(encode(failure(@"No VPN session belongs to this connection."))); return; }
        if ([action isEqual:@"stop"]) [target stop];
        else if ([action isEqual:@"input"] && [message[@"data"] isKindOfClass:NSString.class] && [message[@"data"] length] <= 4096) {
            @try { [target.terminal writeData:[message[@"data"] dataUsingEncoding:NSUTF8StringEncoding]]; } @catch (NSException *exception) { reply(encode(failure(@"VPN input is unavailable."))); return; }
        }
        else { reply(encode(failure(@"Unsupported VPN helper request."))); return; }
        reply(encode(@{ @"ok": @YES }));
    });
}
@end

@interface VPNListener : NSObject <NSXPCListenerDelegate>
@property NSString *team;
@end

@implementation VPNListener
- (BOOL)listener:(NSXPCListener *)listener shouldAcceptNewConnection:(NSXPCConnection *)connection {
    if (connection.effectiveUserIdentifier == 0) return NO;
    [connection setCodeSigningRequirement:requirement(bridgeIdentifier, self.team)];
    VPNSession *session = [VPNSession new]; session.connection = connection; session.owner = connection.effectiveUserIdentifier;
    connection.exportedInterface = [NSXPCInterface interfaceWithProtocol:@protocol(TernestVPNService)];
    connection.exportedObject = session;
    connection.remoteObjectInterface = [NSXPCInterface interfaceWithProtocol:@protocol(TernestVPNEvents)];
    __weak NSXPCConnection *weakConnection = connection;
    connection.invalidationHandler = ^{ dispatch_async(sessionQueue, ^{ if (activeSession.connection == weakConnection) { [activeSession stop]; activeSession.connection = nil; } }); };
    connection.interruptionHandler = ^{ dispatch_async(sessionQueue, ^{ if (activeSession.connection == weakConnection) [activeSession stop]; }); };
    [connection resume];
    return YES;
}
@end

static void writeJSON(NSDictionary *message) {
    @synchronized (NSFileHandle.fileHandleWithStandardOutput) {
        [NSFileHandle.fileHandleWithStandardOutput writeData:encode(message)];
        [NSFileHandle.fileHandleWithStandardOutput writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
    }
}

@interface VPNBridgeEvents : NSObject <TernestVPNEvents>
@end
@implementation VPNBridgeEvents
- (void)event:(NSData *)data { NSDictionary *message = decode(data); if (message) writeJSON(message); }
@end

@interface VPNSelfTest : VPNSession
@property BOOL ready;
@property BOOL cleanupFailed;
@end
@implementation VPNSelfTest
- (void)emit:(NSDictionary *)event {
    if (![event[@"type"] isEqual:@"data"]) return;
    NSString *text = [[NSString alloc] initWithData:[[NSData alloc] initWithBase64EncodedString:event[@"data"] options:0] encoding:NSUTF8StringEncoding];
    if ([text containsString:@"_READY"]) {
        self.ready = YES;
        [@"fail once" writeToFile:[self.directory stringByAppendingPathComponent:@"client.conf.fail"] atomically:NO encoding:NSUTF8StringEncoding error:nil];
        [self stop];
    } else if ([text containsString:@"_CLEANUP_FAILED"]) { self.cleanupFailed = YES; [self stop]; }
}
- (void)finish:(int)status {
    NSString *directory = self.directory;
    [super finish:status];
    BOOL removed = ![NSFileManager.defaultManager fileExistsAtPath:directory];
    writeJSON(@{ @"ready": @(self.ready), @"cleanupFailed": @(self.cleanupFailed), @"removed": @(removed), @"exitCode": @(status), @"protectedSystem": @(protectedPath(@"/usr/bin/true")), @"rejectsUserDirectory": @((BOOL)!protectedPath(NSHomeDirectory())) });
    exit(self.ready && self.cleanupFailed && removed && status == 0 ? 0 : 1);
}
@end

static NSDictionary *helperStatus(void) {
    NSURL *bundle = NSBundle.mainBundle.bundleURL;
    NSString *team = signingInfo(bundle)[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
    if (!team.length || !validSignature(bundle, bridgeIdentifier, team)) return @{ @"status": @"signing-required" };
    if (![bundle.path hasPrefix:@"/Applications/Ternest.app/"]) return @{ @"status": @"installation-required" };
    SMAppService *service = [SMAppService daemonServiceWithPlistName:[serviceName stringByAppendingString:@".plist"]];
    NSArray *statuses = @[@"not-registered", @"enabled", @"approval-required", @"not-found"];
    NSUInteger status = service.status;
    return @{ @"status": status < statuses.count ? statuses[status] : @"not-found", @"team": team };
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *mode = argc > 1 ? @(argv[1]) : @"status";
        if ([mode isEqual:@"validate"]) {
            NSDictionary *message = decode([NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile]);
            writeJSON(@{ @"valid": @(validConfiguration(message[@"protocol"], message[@"config"])) });
            return 0;
        }
        if ([mode isEqual:@"self-test"]) {
            if (geteuid() == 0) return 77;
            sessionQueue = dispatch_queue_create("io.github.F1nnCheung.Ternest.vpn.test", DISPATCH_QUEUE_SERIAL);
            VPNSelfTest *session = [VPNSelfTest new];
            session.directory = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"ternest-native-test-" stringByAppendingString:NSUUID.UUID.UUIDString]];
            [NSFileManager.defaultManager createDirectoryAtPath:session.directory withIntermediateDirectories:NO attributes:@{ NSFilePosixPermissions: @0700 } error:nil];
            NSString *engine = [session.directory stringByAppendingPathComponent:@"engine.sh"];
            [@"case \"$1\" in up) printf 'simulated tunnel ready\\n';; down) if [ -f \"$2.fail\" ]; then /bin/rm \"$2.fail\"; exit 1; fi;; *) exit 1;; esac\n" writeToFile:engine atomically:NO encoding:NSUTF8StringEncoding error:nil];
            session.wireguard = YES; session.phase = @"up"; session.marker = @"SELF_TEST";
            session.arguments = @[@"/bin/sh", engine, @"up", [session.directory stringByAppendingPathComponent:@"client.conf"]];
            session.environment = @[@"PATH=/usr/bin:/bin"];
            dispatch_async(sessionQueue, ^{ NSDictionary *result = [session launchArguments:session.arguments environment:session.environment]; if (![result[@"ok"] boolValue]) { writeJSON(result); exit(1); } });
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [session stop]; writeJSON(failure(@"Native lifecycle self-test timed out.")); exit(1); });
            [NSRunLoop.currentRunLoop run]; return 0;
        }
        if ([mode isEqual:@"daemon"]) {
            if (geteuid() != 0) return 77;
            NSString *team = signingInfo(NSBundle.mainBundle.bundleURL)[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
            if (!team.length || !validSignature(NSBundle.mainBundle.bundleURL, daemonIdentifier, team)) return 77;
            sessionQueue = dispatch_queue_create("io.github.F1nnCheung.Ternest.vpn.session", DISPATCH_QUEUE_SERIAL);
            signal(SIGTERM, SIG_IGN);
            dispatch_source_t termination = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, sessionQueue);
            dispatch_source_set_event_handler(termination, ^{ shuttingDown = YES; if (activeSession) [activeSession stop]; else exit(0); });
            dispatch_resume(termination);
            VPNListener *delegate = [VPNListener new]; delegate.team = team;
            NSXPCListener *listener = [[NSXPCListener alloc] initWithMachServiceName:serviceName];
            listener.delegate = delegate; [listener resume];
            [NSRunLoop.currentRunLoop run];
            return 0;
        }
        NSDictionary *status = helperStatus();
        if ([mode isEqual:@"status"]) { writeJSON(status); return 0; }
        if ([@[@"signing-required", @"installation-required"] containsObject:status[@"status"]]) { writeJSON(failure(status[@"status"])); return 1; }
        if (!trustedParent(status[@"team"])) { writeJSON(failure(@"VPN helper must be launched by the signed Ternest application.")); return 77; }
        SMAppService *service = [SMAppService daemonServiceWithPlistName:[serviceName stringByAppendingString:@".plist"]];
        if ([mode isEqual:@"register"] || [mode isEqual:@"unregister"]) {
            if ([mode isEqual:@"unregister"] && service.status == SMAppServiceStatusEnabled) {
                NSXPCConnection *probe = [[NSXPCConnection alloc] initWithMachServiceName:serviceName options:NSXPCConnectionPrivileged];
                [probe setCodeSigningRequirement:requirement(daemonIdentifier, status[@"team"])];
                probe.remoteObjectInterface = [NSXPCInterface interfaceWithProtocol:@protocol(TernestVPNService)];
                [probe resume];
                __block BOOL idle = NO;
                id<TernestVPNService> proxy = [probe synchronousRemoteObjectProxyWithErrorHandler:^(NSError *error) {}];
                [proxy request:encode(@{ @"type": @"prepare-removal" }) reply:^(NSData *data) { NSDictionary *reply = decode(data); idle = [reply[@"ok"] boolValue] && ![reply[@"active"] boolValue]; }];
                [probe invalidate];
                if (!idle) { writeJSON(failure(@"Disconnect all VPN sessions before removing the system helper.")); return 1; }
            }
            NSError *error = nil;
            BOOL ok = [mode isEqual:@"register"] ? service.status == SMAppServiceStatusEnabled || service.status == SMAppServiceStatusRequiresApproval || [service registerAndReturnError:&error] : [service unregisterAndReturnError:&error];
            if (ok && [mode isEqual:@"register"] && service.status == SMAppServiceStatusRequiresApproval) [SMAppService openSystemSettingsLoginItems];
            writeJSON(ok ? helperStatus() : failure(error.localizedDescription ?: @"System helper operation failed."));
            return ok ? 0 : 1;
        }
        if (![mode isEqual:@"session"] || service.status != SMAppServiceStatusEnabled) { writeJSON(failure(@"System VPN helper is not enabled.")); return 1; }
        NSXPCConnection *connection = [[NSXPCConnection alloc] initWithMachServiceName:serviceName options:NSXPCConnectionPrivileged];
        [connection setCodeSigningRequirement:requirement(daemonIdentifier, status[@"team"])];
        connection.remoteObjectInterface = [NSXPCInterface interfaceWithProtocol:@protocol(TernestVPNService)];
        connection.exportedInterface = [NSXPCInterface interfaceWithProtocol:@protocol(TernestVPNEvents)];
        connection.exportedObject = [VPNBridgeEvents new];
        connection.invalidationHandler = ^{ writeJSON(@{ @"type": @"unavailable" }); exit(1); };
        connection.interruptionHandler = ^{ writeJSON(@{ @"type": @"unavailable" }); exit(1); };
        [connection resume];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            char *line = NULL; size_t capacity = 0;
            while (getline(&line, &capacity, stdin) > 0) {
                NSData *data = [NSData dataWithBytes:line length:strlen(line)];
                NSDictionary *message = decode(data);
                if (!message) continue;
                id<TernestVPNService> proxy = [connection remoteObjectProxyWithErrorHandler:^(NSError *error) { writeJSON(@{ @"type": @"unavailable" }); exit(1); }];
                [proxy request:data reply:^(NSData *reply) {
                    NSMutableDictionary *result = [decode(reply) mutableCopy];
                    result[@"type"] = @"reply"; result[@"id"] = message[@"id"] ?: @0;
                    writeJSON(result);
                }];
            }
            free(line); [connection invalidate]; exit(0);
        });
        [NSRunLoop.currentRunLoop run];
    }
    return 0;
}
