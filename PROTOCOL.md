# The Grover device protocol: capabilities

Generated from `packages/device-protocol/src/capabilities.ts`; do not edit by hand.

Every device sends a versioned manifest of the capabilities below that it supports and has
been granted. The Grover platform offers and routes only what a manifest reports as ready, so
this table is everything a device running this app can be asked to do.

| Capability | Version | Platforms | Permissions | Tools | Frames |
| ---------- | ------- | --------- | ----------- | ----- | ------ |
| `browser.tabs` | 1 | `macos`, `windows`, `linux` | – | `tab_open`, `tab_list`, `tab_finish`, `tab_close`, `navigate`, `snapshot`, `screenshot`, `read`, `scroll`, `wait_for` | – |
| `browser.view` | 1 | `macos`, `windows`, `linux` | – | – | – |
| `canvas.inputs` | 1 | `macos`, `windows`, `linux` | – | – | – |
| `folder.read` | 1 | `macos`, `windows`, `linux` | – | – | – |
| `texts.read` | 1 | `macos` | `full_disk_access` | `list_conversations`, `read_conversation`, `search_messages` | – |
| `texts.send` | 1 | `macos` | `automation_messages` | – | – |
| `texts.watch` | 1 | `macos` | `full_disk_access` | `changes_since` | `changed` |
