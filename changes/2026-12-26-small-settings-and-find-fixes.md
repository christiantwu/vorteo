### Fixes

- On a phone, the text under "Move threads on at" in an account's environment access keeps a readable width.
- A refused "Remove from Host" shows its whole reason inside the card instead of running past the edge.
- Switching a plugin on or off, or removing it, no longer fails the first time because the plugin had just added its own provider.
- Escape closes Find the first time, even with the mouse resting on "Toggle replace".
- If an account is switched off elsewhere while its sign-in window is open, the window says so instead of reporting a lost connection.

## Maintenance review

App only; no wire or stored data change. The percent field ignored its own width on the web and took the text's space; a box around it now sets the width. The Plugins page reads the shared settings just before it saves, and refuses to change a plugin whose source is no longer the one shown. Turning plugins on also refuses if any plugin was added or changed since the page showed them. After a refusal the page shows the current plugins. The refused first save came from a minute-old copy. A click puts a button's tooltip away; when the click also swapped the icon under the mouse, the browser reported the mouse as entering again and the tooltip returned. It now stays away until the mouse leaves. Two browser tests drop the steps that worked around the plugin and Find faults. README overview and onboarding are unchanged.
