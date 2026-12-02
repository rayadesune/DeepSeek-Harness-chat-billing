/**
 * One trigger-anchored dialog seat for the composer spend card, mirroring the
 * behaviour of DSH's own composer stat dialogs: the panel follows its trigger
 * through CSS Anchor Positioning, and an outside pointerdown or Escape closes
 * it. DSH 0.2.2 removed the `useAnchoredPosition` hook this seat used to
 * call, so placement now lives entirely in CSS (see `SpendCard.module.css`):
 * the seat only hands out the shared `anchorName`, which the trigger wears as
 * its `anchor-name` and the panel as its `position-anchor`.
 *
 * DSH's `ui-chat` keeps its equivalent seat in its own private client bundle,
 * so this plugin cannot import it; the dismissal primitive it is built from is
 * public (`@deepseek-ai/dsh-client-ui-primitives`), and the placement recipe
 * it pairs with is reproduced in `SpendCard.module.css` from the same official
 * stat-dialog CSS.
 * @module @rayadesu/dsh-client-ui-billing/useCardDialog
 */
import { type MutableRefObject } from 'react';
/** Open state, the two refs, and the shared CSS anchor name of one card dialog. */
export interface CardDialogSeat {
    open: boolean;
    setOpen: (open: boolean) => void;
    /** Anchor: wraps the trigger pill; carries `anchorName` as its inline `anchor-name`. */
    rootRef: MutableRefObject<HTMLSpanElement | null>;
    panelRef: MutableRefObject<HTMLDivElement | null>;
    /**
     * Unique CSS custom ident shared by the trigger's inline `anchorName` and
     * the panel's inline `positionAnchor` (React camelCase for `anchor-name` /
     * `position-anchor`). Derived from React's `useId`, whose `:r0:` colons are
     * stripped because an anchor name must be a plain ident.
     */
    anchorName: string;
}
/**
 * Own the card's open state and dismissal; placement is CSS-only.
 * @returns the seat; spread `anchorName` onto the trigger and the portaled panel.
 */
export declare function useCardDialog(): CardDialogSeat;
//# sourceMappingURL=useCardDialog.d.ts.map