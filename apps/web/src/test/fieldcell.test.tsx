import { render, screen } from '@testing-library/react';
import '../i18n';
import { FieldCell } from '../components/FieldCell';
import { fieldSeverity } from '../flags';
import type { ReviewField } from '../api/types';

const base: ReviewField = { field: 'tooling', value: null, confidence: 0, reason: 'empty cell', cell: 'G7', raw: null, flags: ['MISSING_VALUE'], needsReview: true };

describe('comparison cell rendering', () => {
  it('marks an error-flagged cell with its severity and reason tooltip', () => {
    render(<FieldCell field={base} currency="EUR" />);
    const el = screen.getByTitle(/empty cell/);
    expect(el).toHaveAttribute('data-severity', 'error');
    expect(el.className).toContain('fcell-error');
  });

  it('marks a warning-flagged cell as warning and shows the parsed value', () => {
    const f: ReviewField = { ...base, field: 'logistics', value: 1.85, confidence: 0.7, reason: 'parsed from text', flags: ['VALUE_PARSED_FROM_TEXT'] };
    render(<FieldCell field={f} currency="EUR" />);
    expect(screen.getByTitle(/parsed from text/)).toHaveAttribute('data-severity', 'warning');
    expect(screen.getByText(/1\.85/)).toBeInTheDocument();
  });

  it('shows the corrected value with the original struck through and clears the flag', () => {
    const f: ReviewField = { ...base, value: 20, flags: ['TOTAL_MISMATCH'], corrected: { value: 24.85, action: 'correct', by: 'u', at: '2026-01-01T00:00:00Z' } };
    const { container } = render(<FieldCell field={f} currency="EUR" />);
    expect(container.querySelector('s')).toHaveTextContent(/20/);
    expect(screen.getByText(/24\.85/)).toBeInTheDocument();
    expect(fieldSeverity(f)).toBeNull();
  });

  it('offers Accept on flagged cells when allowed', () => {
    render(<FieldCell field={base} currency="EUR" onAccept={() => undefined} />);
    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();
  });
});
