// check.c on a Mac, with real
// sockets and real signatures, never the Messages part, Messages or Contacts. `build.sh --test`
// signs this binary ad hoc as `ai.trygrover.listener-check.test` and runs it. Each test prints
// `ok <name>` or `FAIL <name>: <why>`; scripts/messages-part.test.mjs carries the names to the
// traceability gate.
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#include "check.h"

extern char **environ;

static int failures = 0;
static char dir[64];
static char self_path[1024];

#define CHECK(name, cond, why)                                                                     \
  do {                                                                                             \
    if (cond) {                                                                                    \
      printf("ok %s\n", name);                                                                     \
    } else {                                                                                       \
      printf("FAIL %s: %s\n", name, why);                                                          \
      failures++;                                                                                  \
    }                                                                                              \
  } while (0)

static void sock_path(char *out, size_t n, const char *name) { snprintf(out, n, "%s/%s", dir, name); }

static int listen_at(const char *path) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  strncpy(a.sun_path, path, sizeof a.sun_path - 1);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0 || bind(fd, (struct sockaddr *)&a, sizeof a) != 0 || listen(fd, 4) != 0) return -1;
  return fd;
}

static int connect_to(const char *path) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  strncpy(a.sun_path, path, sizeof a.sun_path - 1);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0 || connect(fd, (struct sockaddr *)&a, sizeof a) != 0) return -1;
  return fd;
}

/* A listener of other code: Apple's `nc -lU`, a platform binary. */
static pid_t start_nc(const char *path) {
  pid_t pid = 0;
  char *argv[] = {"/usr/bin/nc", "-lU", (char *)path, NULL};
  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0);
  if (posix_spawn(&pid, argv[0], &fa, NULL, argv, environ) != 0) pid = 0;
  posix_spawn_file_actions_destroy(&fa);
  struct stat st;
  for (int i = 0; pid && i < 200 && stat(path, &st) != 0; i++) usleep(10000);
  return pid;
}

static void stop(pid_t pid) {
  if (pid <= 0) return;
  kill(pid, SIGTERM);
  waitpid(pid, NULL, 0);
}

static void test_self_signing(void) {
  char *id = NULL, *team = NULL;
  int ok = glc_self_signing(&id, &team);
  CHECK("test_the_app_reads_its_own_signing_identifier_and_team", ok == 1 && id &&
            strcmp(id, "ai.trygrover.listener-check.test") == 0 && team == NULL,
        id ? id : "no identifier");
  free(id);
  free(team);
}

static void test_designated_requirement(char **own_dr) {
  *own_dr = glc_designated_requirement(self_path);
  CHECK("test_a_signed_codes_designated_requirement_is_read_from_its_signature",
        *own_dr && strstr(*own_dr, "cdhash") != NULL, *own_dr ? *own_dr : "none");
  char missing[128];
  sock_path(missing, sizeof missing, "missing");
  char *none = glc_designated_requirement(missing);
  char plain[128];
  sock_path(plain, sizeof plain, "plain");
  FILE *f = fopen(plain, "w");
  if (f) fputs("not code\n", f), fclose(f);
  char *unsigned_dr = glc_designated_requirement(plain);
  CHECK("test_no_part_or_an_unsigned_one_has_no_requirement",
        none == NULL && unsigned_dr == NULL && glc_designated_requirement("") == NULL,
        "a requirement came back");
  free(none);
  free(unsigned_dr);
  unlink(plain);
}

static void test_same_code_listener(const char *own_dr) {
  char path[128];
  sock_path(path, sizeof path, "self.sock");
  int l = listen_at(path);
  int c = l >= 0 ? connect_to(path) : -1;
  CHECK("test_a_listener_that_satisfies_the_requirement_is_accepted",
        c >= 0 && glc_peer_satisfies(c, own_dr) == 1, "refused");
  CHECK("test_a_listener_with_another_identifier_is_refused",
        c >= 0 && glc_peer_satisfies(c, "identifier \"ai.trygrover.desktop.messages\"") == 0,
        "accepted");
  CHECK("test_a_requirement_that_does_not_parse_or_is_empty_refuses",
        c >= 0 && glc_peer_satisfies(c, "not a requirement") == 0 && glc_peer_satisfies(c, "") == 0 &&
            glc_peer_satisfies(c, NULL) == 0,
        "accepted");
  if (c >= 0) close(c);
  if (l >= 0) close(l);
  unlink(path);
}

static void test_other_code_listener(const char *own_dr) {
  char path[128];
  sock_path(path, sizeof path, "nc.sock");
  pid_t nc = start_nc(path);
  int c = nc ? connect_to(path) : -1;
  // The check reads the listener's identity, not this process's: nc is Apple's code, not ours.
  CHECK("test_a_listener_of_other_code_is_refused",
        c >= 0 && glc_peer_satisfies(c, own_dr) == 0, c < 0 ? "no nc listener" : "accepted");
  CHECK("test_the_check_names_the_listener_not_the_app",
        c >= 0 && glc_peer_satisfies(c, "anchor apple") == 1, "nc not seen as Apple's");
  if (c >= 0) close(c);
  stop(nc);
  unlink(path);
}

static void test_not_a_socket(const char *own_dr) {
  int p[2] = {-1, -1};
  int piped = pipe(p) == 0;
  CHECK("test_a_descriptor_that_is_no_connected_socket_refuses",
        piped && glc_peer_satisfies(p[0], own_dr) == 0 && glc_peer_satisfies(-1, own_dr) == 0,
        "accepted");
  if (piped) close(p[0]), close(p[1]);
}

int main(void) {
  uint32_t size = sizeof self_path;
  if (_NSGetExecutablePath(self_path, &size) != 0) return 2;
  strcpy(dir, "/tmp/glc.XXXXXX");
  if (!mkdtemp(dir)) return 2;
  char *own_dr = NULL;
  test_self_signing();
  test_designated_requirement(&own_dr);
  if (own_dr) {
    test_same_code_listener(own_dr);
    test_other_code_listener(own_dr);
    test_not_a_socket(own_dr);
  }
  free(own_dr);
  rmdir(dir);
  printf("%s\n", failures ? "FAILED" : "PASSED");
  return failures ? 1 : 0;
}
