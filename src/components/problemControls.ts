export const problemControls = {
  '[role=radiogroup]': { flexWrap: 'wrap' },
  '@media (max-width: 700px), (pointer: coarse)': {
    'button, a, [role=tab], [role=radiogroup] label': { minHeight: 44, minWidth: 44 },
    // Grafana sets the height on the Input wrapper, including in Combobox.
    'div:has(> div > input:not([type=radio], [type=checkbox], [type=hidden]))': { minHeight: 44 },
  },
} as const;
