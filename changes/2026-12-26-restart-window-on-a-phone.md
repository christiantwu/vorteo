### Fixes

- An explanation opened with a tap stays open when a mouse is also connected. It used to close after about a tenth of a second.
- In the Restart Host window on a phone, the text beside "Restart and close terminals" keeps a readable width. The button moves below it.

## Maintenance review

App only. With a mouse resting elsewhere on the page, the browser follows a tap with a mouse-out event that has no pointer type. The tooltip took it for a mouse leaving. After a finger press, only a real mouse or pen leaving closes the tooltip now; a second tap, a tap elsewhere, Escape and moving the trigger still close it. With such a mouse connected, a second tap brings a new mouse-over first, so the tooltip remembers that a tap opened it. A phone without a mouse was probably never affected. The packaged test of a greyed-out update button found this and is unchanged. No wire or stored data change. README overview and onboarding are unchanged.
