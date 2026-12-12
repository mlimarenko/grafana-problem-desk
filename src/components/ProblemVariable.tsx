import React, { useState } from 'react';
import { Combobox, Field, type ComboboxOption } from '@grafana/ui';
import { fetchSuggestions, type SuggestionField } from '../api';
import { useI18n } from '../i18n';
import { fitsFilter, type WorkspaceQuery } from '../lib/query';

interface Props {
  target: SuggestionField;
  query: WorkspaceQuery;
  value: string;
  className: string;
  onChange: (value: string, exact: boolean) => void;
}

export function ProblemVariable({ target, query, value, className, onChange }: Props) {
  const { messages: { filters: f } } = useI18n();
  const [invalid, setInvalid] = useState(false);
  const host = target.field === 'host';
  const label = host ? f.host : target.field === 'group' ? f.group : f.labelValue;
  const placeholder = host ? f.hostPlaceholder : target.field === 'group' ? f.allGroups : f.labelValuePlaceholder;
  const maxBytes = target.field === 'label' ? 1024 : 256;

  async function options(input: string): Promise<Array<ComboboxOption<string>>> {
    const text = host ? input.trim() : input;
    const info = (message: string) => ({ value: '', label: message, infoOption: true });
    if (!fitsFilter(text, maxBytes)) return [info(f.textTooLong)];
    try {
      const { values, truncated } = await fetchSuggestions(query, target, text);
      const items: Array<ComboboxOption<string>> = values.map((value) => ({ value, label: value, exact: true }));
      if (truncated) items.push(info(f.refine));
      return items;
    } catch {
      return [info(f.unavailable)];
    }
  }

  return (
    <Field label={label} className={className} invalid={invalid} error={invalid ? f.textTooLong : undefined}>
      <Combobox<string>
        aria-label={label}
        disabled={target.field === 'label' && !target.key}
        placeholder={placeholder}
        options={options}
        isClearable
        createCustomValue
        customValueDescription={host ? f.hostContains : f.useValue}
        noOptionsMessage={f.noMatches}
        value={value ? { value, label: host && !query.hostExact ? f.contains(value) : value } : null}
        onChange={(option) => {
          const next = host ? option?.value.trim() ?? '' : option?.value ?? '';
          const valid = fitsFilter(next, maxBytes);
          setInvalid(!valid);
          if (valid) onChange(next, Boolean(option && 'exact' in option));
        }}
      />
    </Field>
  );
}
