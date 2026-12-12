import { css } from '@notrecode/design/css'

/**
 * The three states of dshfiles' `StepGlyph` (`components/motion/step-glyph.tsx`), as 14 px masks: a check in a disc, a
 * ring with a dot, a hollow ring. The deeper states (locked, failed, attention) belong to a run's steps, not a plan's.
 */
const glyphBase = {
  flex: 'none',
  width: '14px',
  height: '14px',
  alignSelf: 'center',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

/** The one plan/run header band: what the call did, its meta muted, the aggregate right-aligned (the workflow card). */
const headingBase = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  paddingInline: 1,
  minHeight: '32px',
  borderRadius: 'sm',
  backgroundColor: 'bg-hover',
  fontSize: 'sm',
  fontFamily: 'sans',
} as const

export const stepTrail = {
  card: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingBlock: 0.5, minWidth: 0 }),
  // No frame: the tool row above is the card's header, and DSH's box-in-a-box is the part this port drops.
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  // A seat, not a control: a step is read, never clicked. 24 px at rest (the trail's `sm` row), 32 on a phone.
  row: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    minHeight: '24px',
    fontSize: 'sm',
    lineHeight: 'snug',
    color: 'fg-muted',
    phone: { minHeight: '32px', alignItems: 'center' },
  }),
  heading: css.class({ ...headingBase, phone: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', paddingBlock: 0.5 } }),
  headingTitle: css.class({ minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontWeight: 'medium', color: 'fg' }),
  headingMeta: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontWeight: 'normal' }),
  // No color: the workflow card says its own (a failure's ink, a quiet count); the placement is the shared part.
  headingAggregate: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    marginInlineStart: 'auto',
    flex: 'none',
    fontSize: 'xs',
    fontWeight: 'medium',
    fontVariantNumeric: 'tabular-nums',
    // A phone keeps a long aggregate (a workflow's "Failed 1 of 4") on its own line under the title.
    phone: { gridColumn: '1 / -1', marginInlineStart: 0 },
  }),
  current: css.class({ color: 'fg', fontWeight: 'semibold' }),
  label: css.class({ flex: '1 1 0px', minWidth: 0, overflowWrap: 'anywhere' }),
  duration: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', fontVariantNumeric: 'tabular-nums', color: 'fg-subtle' }),
  done: css.class({ color: 'success-ink' }),
  pending: css.class({ color: 'fg-subtle' }),
  glyph: {
    completed: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M9 12l2 2 4-4'/%3E%3C/svg%3E")`,
    }),
    in_progress: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Ccircle cx='12' cy='12' r='3' fill='black' stroke='none'/%3E%3C/svg%3E")`,
    }),
    failed: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M9 9l6 6M15 9l-6 6'/%3E%3C/svg%3E")`,
    }),
    skipped: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M9 12h6'/%3E%3C/svg%3E")`,
    }),
    pending: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3C/svg%3E")`,
    }),
    // A done step reads as DSH's solid disc, its check knocked out: the row's wash shows through, so it works on hover.
    checked: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill-rule='evenodd' d='M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM7.7 12 9 10.7l2 2 3.3-3.3 1.3 1.3-4.6 4.6Z'/%3E%3C/svg%3E")`,
    }),
  },
  // The one control in the card: 28 px on a pointer, 44 on a phone, never a filled button (nothing here writes).
  control: css.class({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px' },
  }),
}
