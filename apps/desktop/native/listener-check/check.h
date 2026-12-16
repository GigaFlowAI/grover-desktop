// the browser part's side of
// the control socket's code-signature check, the mirror of the Messages part's peer check. Plain
// C on Security.framework; `addon.c` exposes it to the main process as a Node-API addon.
#ifndef GROVER_LISTENER_CHECK_H
#define GROVER_LISTENER_CHECK_H

/* 1 when the process at the other end of the connected Unix socket `fd` (its audit token,
   `LOCAL_PEERTOKEN`) is valid code that satisfies `requirement` (code-requirement language);
   0 when it doesn't, or anything fails. */
int glc_peer_satisfies(int fd, const char *requirement);

/* The designated requirement of the signed code at `path` (a bundle or an executable), after its
   signature checks out; NULL when it doesn't or anything fails. The caller frees it. */
char *glc_designated_requirement(const char *path);

/* This process's signing identifier and team id (NULL when it has none). 1 when the process has a
   signing identifier at all, else 0 (and both are NULL). The caller frees both. */
int glc_self_signing(char **identifier, char **team);

#endif
