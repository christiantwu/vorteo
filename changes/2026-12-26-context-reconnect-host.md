### Fixes

- The Reconnect button in a thread's context details can sign the account in. Its window used to say the connection to the Host was lost, even when it was fine.

## Maintenance review

App only; no wire or stored data change. The usage card in the context details was drawn without its Host, so the window took the Host for disconnected. The card still offers a connection only when the usage asks for one, as before, and still has no usage reset button. For the computer's own Claude login in an installation the button is now "Add account", as everywhere else, because that login cannot be reconnected there. README overview and onboarding are unchanged.
