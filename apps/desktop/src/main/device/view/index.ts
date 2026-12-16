// the desktop as a host of Grover's view.
export { createViewHost, type ViewHost, type ViewHostDeps, type ViewToolResult } from './host'
export { memoryCookies, type ViewCookies } from './cookies'
export { toViewSnapshot, snapshotHash, viewLine } from './snapshot'
export { workTabs } from './work-tabs'
export { createActivity, isPersonInput, INPUT_REPORT_MS, type Activity } from './activity'
export {
  createProfileBridge,
  memoryProfileJar,
  siteOfDomain,
  type ProfileBridge,
  type ProfileJar,
} from './profile-bridge'
