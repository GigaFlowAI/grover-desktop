import type { WebContents } from 'electron'
import { mainPermissionAllowed } from './permissions.rules'

/**
 * the main view's session allows notifications, media and pointer lock for the Grover origin only,
 * `fullscreen` and clipboard writes, never reads, to its top frame, and `display-capture` only to the main view's top frame while `screen@1` holds an arm.
 * Every other permission, and every other web contents on this session, is denied.
 */
export function guardMainSession(
  wc: WebContents,
  origin: string,
  displayArmed: () => boolean,
): void {
  const session = wc.session
  session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      mainPermissionAllowed(
        {
          permission,
          requestingUrl: details.requestingUrl,
          isMainView: contents === wc,
          isMainFrame: 'isMainFrame' in details && details.isMainFrame,
          displayArmed: displayArmed(),
        },
        origin,
      ),
    ),
  )
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    mainPermissionAllowed(
      {
        permission,
        requestingUrl: requestingOrigin,
        isMainView: contents === wc,
        isMainFrame: details.isMainFrame,
        displayArmed: displayArmed(),
      },
      origin,
    ),
  )
}
