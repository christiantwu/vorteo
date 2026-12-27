### Fixes

- The Reconnect window in a thread's context details no longer says the connection to the Host was lost when it is fine.

## Maintenance review

App only; no wire or stored data change. The usage card in the context details was drawn without its Host, so the window took the Host for disconnected. The card still offers a connection only when the usage asks for one, as before, and still has no usage reset button. README overview and onboarding are unchanged.
