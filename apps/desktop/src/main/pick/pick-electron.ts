import { dialog, type BaseWindow } from 'electron'
import { createPicker, PICK_DIALOG, type PickBridge } from './picker'

/** the Mac's own dialog, on Grover's window. The page gives it nothing. */
export const electronPicker = (window: BaseWindow): PickBridge =>
  createPicker({
    dialog: async () => {
      const r = await dialog.showOpenDialog(window, { properties: [...PICK_DIALOG.properties] })
      return r.canceled ? [] : r.filePaths
    },
  })
