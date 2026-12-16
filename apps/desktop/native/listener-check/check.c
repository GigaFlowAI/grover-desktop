// see check.h.
#include "check.h"

#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>

// <sys/un.h>: spelled out in case the SDK hides them.
#ifndef SOL_LOCAL
#define SOL_LOCAL 0
#endif
#ifndef LOCAL_PEERTOKEN
#define LOCAL_PEERTOKEN 0x006
#endif

static void release(CFTypeRef ref) {
  if (ref) CFRelease(ref);
}

static char *copy_string(CFStringRef s) {
  if (!s || CFGetTypeID(s) != CFStringGetTypeID()) return NULL;
  CFIndex size =
      CFStringGetMaximumSizeForEncoding(CFStringGetLength(s), kCFStringEncodingUTF8) + 1;
  char *out = malloc((size_t)size);
  if (out && !CFStringGetCString(s, out, size, kCFStringEncodingUTF8)) {
    free(out);
    out = NULL;
  }
  return out;
}

int glc_peer_satisfies(int fd, const char *requirement) {
  if (fd < 0 || !requirement || !*requirement) return 0;
  audit_token_t token;
  socklen_t len = sizeof token;
  if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) != 0 || len != sizeof token)
    return 0;

  int ok = 0;
  CFStringRef text = NULL;
  SecRequirementRef req = NULL;
  CFDataRef data = NULL;
  CFDictionaryRef attrs = NULL;
  SecCodeRef code = NULL;
  const void *keys[1];
  const void *values[1];

  text = CFStringCreateWithCString(NULL, requirement, kCFStringEncodingUTF8);
  if (!text || SecRequirementCreateWithString(text, kSecCSDefaultFlags, &req) != errSecSuccess)
    goto out;
  data = CFDataCreate(NULL, (const UInt8 *)&token, sizeof token);
  if (!data) goto out;
  keys[0] = kSecGuestAttributeAudit;
  values[0] = data;
  attrs = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks,
                             &kCFTypeDictionaryValueCallBacks);
  if (!attrs || SecCodeCopyGuestWithAttributes(NULL, attrs, kSecCSDefaultFlags, &code) !=
                    errSecSuccess)
    goto out;
  // The running process's code (the kernel's view of its pages) and its signature against the
  // requirement. Default flags only: the dynamic check refuses kSecCSDoNotValidateResources (the
  // C tests caught it). Its cost on the main thread is measured on a Mac (015.md, check 14).
  ok = SecCodeCheckValidity(code, kSecCSDefaultFlags, req) == errSecSuccess;
out:
  release(code);
  release(attrs);
  release(data);
  release(req);
  release(text);
  return ok;
}

char *glc_designated_requirement(const char *path) {
  if (!path || !*path) return NULL;
  char *out = NULL;
  CFURLRef url = NULL;
  SecStaticCodeRef code = NULL;
  SecRequirementRef req = NULL;
  CFStringRef text = NULL;

  url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path),
                                                false);
  if (!url || SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &code) != errSecSuccess) goto out;
  // The executable's pages and the sealed Info.plist; resources (the part's Node and core) are
  // left to the outer app's seal, so this stays fast on the main thread.
  if (SecStaticCodeCheckValidity(code, kSecCSCheckAllArchitectures | kSecCSDoNotValidateResources,
                                 NULL) != errSecSuccess)
    goto out;
  if (SecCodeCopyDesignatedRequirement(code, kSecCSDefaultFlags, &req) != errSecSuccess) goto out;
  if (SecRequirementCopyString(req, kSecCSDefaultFlags, &text) != errSecSuccess) goto out;
  out = copy_string(text);
out:
  release(text);
  release(req);
  release(code);
  release(url);
  return out;
}

int glc_self_signing(char **identifier, char **team) {
  *identifier = NULL;
  *team = NULL;
  SecCodeRef self = NULL;
  SecStaticCodeRef code = NULL;
  CFDictionaryRef info = NULL;
  if (SecCodeCopySelf(kSecCSDefaultFlags, &self) != errSecSuccess) goto out;
  if (SecCodeCopyStaticCode(self, kSecCSDefaultFlags, &code) != errSecSuccess) goto out;
  if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info) != errSecSuccess)
    goto out;
  *identifier = copy_string(CFDictionaryGetValue(info, kSecCodeInfoIdentifier));
  if (*identifier) *team = copy_string(CFDictionaryGetValue(info, kSecCodeInfoTeamIdentifier));
out:
  release(info);
  release(code);
  release(self);
  return *identifier != NULL;
}
