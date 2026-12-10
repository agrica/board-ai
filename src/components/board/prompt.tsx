'use client';

import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import type { PromptAnswerValuesT, PromptContent } from '@/lib/board/schema';
import { checkPromptAnswer } from '@/lib/board/schema-plain';
import { type Formatters, formatters } from '@/lib/i18n/format';
import { type Messages, messagesFor } from '@/lib/i18n/messages';
import { useFormatters, useMessages } from '@/lib/i18n/react';
import { MarkdownText } from './markdown-text';
import { ACTION_HEADERS } from './action-headers';

type Prompt = z.infer<typeof PromptContent>;
type Field = Prompt['fields'][number];
type Value = PromptAnswerValuesT[string];
type Answer = { values: PromptAnswerValuesT; at: string };

/** A radio list stays readable up to this many options; past it a dropdown takes less room. */
const RADIO_MAX = 5;

export { ACTION_HEADERS };

type PromptMessages = Messages['prompt'];
const FR_PROMPT = messagesFor('fr').prompt;

/** Sends the user's answer; resolves the stored answer or a message for the user in the page language (French by default). */
export async function postAnswer(board: string, card: string, values: PromptAnswerValuesT, t: PromptMessages = FR_PROMPT): Promise<{ ok: true; answer: Answer } | { ok: false; error: string }> {
  let response: Response;
  try {
    response = await fetch(`/api/boards/${encodeURIComponent(board)}/cards/${encodeURIComponent(card)}/answer`, {
      method: 'POST',
      headers: ACTION_HEADERS,
      body: JSON.stringify({ values }),
    });
  } catch {
    return { ok: false, error: t.unreachable };
  }
  if (!response.ok) {
    // The body speaks to the model, in English (validation details): the developer console gets it, the user a
    // sentence in the page language saying what to do.
    const detail = await response.text().catch(() => '');
    if (detail) console.warn(`Prompt answer refused (${response.status}): ${detail.slice(0, 300)}`);
    return { ok: false, error: t.refusals[response.status] ?? t.refused(response.status) };
  }
  const stored = (await response.json().catch(() => null)) as { content?: { answer?: Answer } } | null;
  return { ok: true, answer: stored?.content?.answer ?? { values, at: new Date().toISOString() } };
}

/** An answer as the user would say it: "Oui", "a, b", the number in the page language's format (French by default). */
export function formatValue(field: Field | undefined, value: Value | undefined, t: PromptMessages = FR_PROMPT, f: Formatters = formatters('fr')): string {
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return '—';
  if (typeof value === 'boolean') return value ? t.yes : t.no;
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number') return f.number.format(value);
  return field ? value : String(value);
}

function AnswerView({ fields, answer }: { fields: Field[]; answer: Answer | undefined }) {
  const t = useMessages().prompt;
  const f = useFormatters();
  return (
    <VStack gap={2}>
      <HStack gap={2} align="center">
        <Text weight="semibold">{t.sent}</Text>
        {answer ? <Timestamp value={answer.at} format="relative_short" /> : null}
      </HStack>
      {answer ? (
        <MetadataList columns="single">
          {fields.map((field) => (
            <MetadataListItem key={field.id} label={field.label}>
              <Text>{formatValue(field, answer.values[field.id], t, f)}</Text>
            </MetadataListItem>
          ))}
        </MetadataList>
      ) : (
        <Text type="supporting" color="secondary">
          {t.answeredElsewhere}
        </Text>
      )}
    </VStack>
  );
}

const initial = (field: Field): Value | undefined => (field.kind === 'checkbox' ? false : field.kind === 'choice' && field.multiple ? [] : undefined);

/** The values to send: empty optional fields are left out, so Claude reads only what the user filled in. */
export function collectValues(fields: readonly Field[], state: Record<string, Value | undefined>): PromptAnswerValuesT {
  const out: PromptAnswerValuesT = {};
  for (const field of fields) {
    const v = state[field.id];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    out[field.id] = v;
  }
  return out;
}

function FieldInput({ field, value, onChange, isDisabled }: { field: Field; value: Value | undefined; onChange: (v: Value | undefined) => void; isDisabled: boolean }) {
  const t = useMessages().prompt;
  const required = field.required ?? false;
  switch (field.kind) {
    case 'checkbox':
      return <CheckboxInput label={field.label} value={value === true} onChange={(checked) => onChange(checked)} isRequired={required} isDisabled={isDisabled} />;
    case 'number':
      return (
        <NumberInput
          label={field.label}
          value={typeof value === 'number' ? value : null}
          onChange={(n) => onChange(Number.isFinite(n) ? n : undefined)}
          min={field.min ?? null}
          max={field.max ?? null}
          isRequired={required}
          isDisabled={isDisabled}
        />
      );
    case 'text':
      return <TextInput label={field.label} value={typeof value === 'string' ? value : ''} onChange={(text) => onChange(text)} isRequired={required} isDisabled={isDisabled} />;
    case 'choice': {
      const options = field.options ?? [];
      if (field.multiple) {
        return (
          <CheckboxList label={field.label} value={Array.isArray(value) ? value : []} onChange={(values) => onChange(values)} isRequired={required} isDisabled={isDisabled} density="compact">
            {options.map((option) => (
              <CheckboxListItem key={option} value={option} label={option} />
            ))}
          </CheckboxList>
        );
      }
      if (options.length <= RADIO_MAX) {
        return (
          <RadioList label={field.label} value={typeof value === 'string' ? value : ''} onChange={(v) => onChange(v)} isRequired={required} isDisabled={isDisabled}>
            {options.map((option) => (
              <RadioListItem key={option} value={option} label={option} />
            ))}
          </RadioList>
        );
      }
      return (
        <Selector
          label={field.label}
          options={options}
          value={typeof value === 'string' ? value : undefined}
          onChange={(v) => onChange(v ?? undefined)}
          placeholder={t.choose}
          isRequired={required}
          isDisabled={isDisabled}
        />
      );
    }
  }
}

/**
 * A question from Claude to the user: the form posts the answer to the board, which stores it in the card, and
 * Claude reads it back (board_await_answer). Once answered it shows the answer read-only.
 */
export function PromptBody({ content, card, board, isWall = false }: { content: Prompt; card: string; board?: string; isWall?: boolean }) {
  const [state, setState] = useState<Record<string, Value | undefined>>(() => Object.fromEntries(content.fields.map((f) => [f.id, initial(f)])));
  const [sent, setSent] = useState<Answer | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  const t = useMessages().prompt;

  if (content.state === 'answered' || sent) return (
    <VStack gap={3}>
      <MarkdownText>{content.question}</MarkdownText>
      <AnswerView fields={content.fields} answer={content.answer ?? sent ?? undefined} />
    </VStack>
  );

  // The wall is a display: nobody fills a form on it, and without a board id there is nowhere to post.
  const reason = isWall ? t.wall : board ? null : t.noBoard;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!board || isSending) return;
    const values = collectValues(content.fields, state);
    // The shared check speaks to the model in English; the user gets the names of the fields to fix.
    const invalid = content.fields.filter((f) => checkPromptAnswer([f], f.id in values ? { [f.id]: values[f.id] } : {}).length > 0);
    if (invalid.length) {
      setErrors([t.invalid(invalid.map((f) => f.label).join(', '), invalid.length)]);
      return;
    }
    setErrors([]);
    setIsSending(true);
    const result = await postAnswer(board, card, values, t);
    setIsSending(false);
    if (result.ok) setSent(result.answer);
    else setErrors([result.error]);
  };

  return (
    <form onSubmit={submit} noValidate aria-label={t.form}>
      <VStack gap={3}>
        <MarkdownText>{content.question}</MarkdownText>
        <FormLayout>
          {content.fields.map((field) => (
            <FieldInput
              key={field.id}
              field={field}
              value={state[field.id]}
              onChange={(v) => setState((s) => ({ ...s, [field.id]: v }))}
              isDisabled={reason !== null || isSending}
            />
          ))}
        </FormLayout>
        {errors.length ? <Banner status="error" title={t.notSent} description={errors.join(' ')} collapsible={false} /> : null}
        <HStack gap={2} align="center">
          <Button type="submit" variant="primary" label={content.submitLabel ?? t.submit} isLoading={isSending} isDisabled={reason !== null} />
          {reason ? (
            <Text type="supporting" color="secondary">
              {reason}
            </Text>
          ) : null}
        </HStack>
      </VStack>
    </form>
  );
}
