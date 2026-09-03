// Short label for a checkout path: its last segment, e.g.
// "/home/dev/Work/repo/.claude/worktrees/feature" → "feature".
export function checkoutName(checkout: string): string {
  return checkout.split(/[\\/]/).filter(Boolean).pop() ?? checkout;
}
