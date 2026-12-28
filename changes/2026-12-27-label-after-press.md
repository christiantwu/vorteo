### Fixes

- A button's label appears again when you point at it after pressing it. On buttons that change their icon while they work, such as **Refresh** in Usage, it could stay away once.

## Maintenance review

App only (`components/ui/tooltip.tsx`), a repair of a change in 26.12.2700. Since then a press put the label away until the button heard that the mouse had left. When the icon under the mouse is replaced just before the mouse moves off, the browser may report no leaving, so the next hover showed nothing. A mouse move anywhere outside the button now ends it too. The listener exists only between the press and that move. Escape in Find still closes it the first time. No wire or stored data change. README overview and onboarding are unchanged.
