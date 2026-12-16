// check.c as a Node-API addon
// for the app's main process (`src/main/capabilities/macos/listener.ts` loads it):
//
//   peerSatisfies(fd: number, requirement: string): boolean
//   designatedRequirement(path: string): string | null
//   selfSigning(): { identifier: string, team: string | null } | null
//
// Node-API is a stable C ABI, so the addon is built once with clang (build.sh) and loads in any
// Electron; the few declarations it needs are spelled out here rather than adding a headers
// package (symbols resolve from the host process at load: `-undefined dynamic_lookup`).
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

#include "check.h"

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status; // napi_ok is 0
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *,
                                    napi_value *, void **);
extern napi_status napi_get_value_int32(napi_env, napi_value, int32_t *);
extern napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern napi_status napi_get_boolean(napi_env, bool, napi_value *);
extern napi_status napi_get_null(napi_env, napi_value *);
extern napi_status napi_create_object(napi_env, napi_value *);
extern napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *,
                                        napi_value *);
extern napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);

#define NAPI_AUTO_LENGTH SIZE_MAX
#define TEXT_MAX 8192 // a requirement or a path; anything longer is refused

static napi_value null_value(napi_env env) {
  napi_value v = NULL;
  napi_get_null(env, &v);
  return v;
}

static napi_value string_or_null(napi_env env, const char *s) {
  napi_value v = NULL;
  if (!s || napi_create_string_utf8(env, s, NAPI_AUTO_LENGTH, &v) != 0) return null_value(env);
  return v;
}

/* Argument `i` as a fresh C string, or NULL (not a string, empty, too long). */
static char *string_arg(napi_env env, napi_value *argv, size_t argc, size_t i) {
  size_t len = 0;
  if (i >= argc || napi_get_value_string_utf8(env, argv[i], NULL, 0, &len) != 0 || len == 0 ||
      len > TEXT_MAX)
    return NULL;
  char *s = malloc(len + 1);
  if (s && napi_get_value_string_utf8(env, argv[i], s, len + 1, &len) != 0) {
    free(s);
    s = NULL;
  }
  return s;
}

static napi_value peer_satisfies(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  int32_t fd = -1;
  int ok = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == 0 && argc >= 2 &&
      napi_get_value_int32(env, argv[0], &fd) == 0) {
    char *req = string_arg(env, argv, argc, 1);
    ok = req ? glc_peer_satisfies(fd, req) : 0;
    free(req);
  }
  napi_value v = NULL;
  napi_get_boolean(env, ok == 1, &v);
  return v;
}

static napi_value designated_requirement(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0) return null_value(env);
  char *path = string_arg(env, argv, argc, 0);
  char *dr = path ? glc_designated_requirement(path) : NULL;
  napi_value v = string_or_null(env, dr);
  free(dr);
  free(path);
  return v;
}

static napi_value self_signing(napi_env env, napi_callback_info info) {
  (void)info;
  char *identifier = NULL, *team = NULL;
  napi_value v = NULL;
  if (glc_self_signing(&identifier, &team) && napi_create_object(env, &v) == 0) {
    napi_set_named_property(env, v, "identifier", string_or_null(env, identifier));
    napi_set_named_property(env, v, "team", string_or_null(env, team));
  } else {
    v = null_value(env);
  }
  free(identifier);
  free(team);
  return v;
}

static void export_fn(napi_env env, napi_value exports, const char *name, napi_callback cb) {
  napi_value fn = NULL;
  if (napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, NULL, &fn) == 0)
    napi_set_named_property(env, exports, name, fn);
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) {
  return 8;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env,
                                                                           napi_value exports) {
  export_fn(env, exports, "peerSatisfies", peer_satisfies);
  export_fn(env, exports, "designatedRequirement", designated_requirement);
  export_fn(env, exports, "selfSigning", self_signing);
  return exports;
}
