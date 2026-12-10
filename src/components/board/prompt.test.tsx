// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { PromptContent } from '@/lib/board/schema';
import { ACTION_HEADERS, collectValues, formatValue, postAnswer, PromptBody } from './prompt';

type Prompt = z.infer<typeof PromptContent>;
const fields: Prompt['fields'] = [
  { id: 'strategy', kind: 'choice', label: 'Stratégie', options: ['Big bang', 'Progressive'], required: true },
  { id: 'ok', kind: 'checkbox', label: 'Sauvegarder' },
  { id: 'notes', kind: 'text', label: 'Remarques' },
];
const prompt = (extra: Partial<Prompt> = {}): Prompt => ({ type: 'prompt', question: 'Quelle **stratégie** ?', fields, ...extra });
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const send = () => act(async () => fireEvent.click(screen.getByRole('button', { name: 'Envoyer' })));

describe('PromptBody', () => {
  it('refuses a form missing a required field, naming it in French', async () => {
    render(<PromptBody content={prompt()} card="ask" board="main" />);
    expect(screen.getByText('stratégie')).toBeTruthy();
    await send();
    expect(screen.getByText('Vérifiez le champ : Stratégie.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the answer with the action headers, then shows it read-only', async () => {
    const at = '2026-12-10T08:00:00Z';
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'ask', content: { answer: { values: { strategy: 'Progressive', ok: true }, at } } }), { status: 200 }));
    render(<PromptBody content={prompt()} card="ask" board="main" />);
    act(() => fireEvent.click(screen.getByRole('radio', { name: 'Progressive' })));
    act(() => fireEvent.click(screen.getByRole('checkbox', { name: 'Sauvegarder' })));
    await send();
    await waitFor(() => expect(screen.getByText('Réponse envoyée')).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/boards/main/cards/ask/answer');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual(ACTION_HEADERS);
    // The empty optional text is left out.
    expect(JSON.parse(String(init?.body))).toEqual({ values: { strategy: 'Progressive', ok: true } });
    expect(screen.getByText('Progressive')).toBeTruthy();
    expect(screen.getByText('Oui')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });

  it.each([
    [() => Promise.resolve(new Response('', { status: 409 })), 'Cette question a déjà reçu une réponse.'],
    [() => Promise.resolve(new Response('bad origin', { status: 403 })), 'Le board a refusé la réponse : rechargez la page puis réessayez.'],
    [() => Promise.resolve(new Response('Invalid answer: values.x: expected string', { status: 400 })), 'La réponse ne correspond plus aux champs de la question : rechargez la carte.'],
    [() => Promise.resolve(new Response('', { status: 500 })), 'Le board a refusé la réponse (erreur 500) : réessayez ou rechargez la page.'],
    [() => Promise.reject(new TypeError('offline')), 'Le serveur du board ne répond pas : réessayez dans un instant.'],
  ])('reports a failed post in French, never the server text (%#)', async (reply, message) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockImplementation(reply);
    render(<PromptBody content={prompt()} card="ask" board="main" />);
    act(() => fireEvent.click(screen.getByRole('radio', { name: 'Big bang' })));
    await send();
    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
    expect(screen.queryByText(/bad origin|Invalid answer/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeTruthy();
    warn.mockRestore();
  });

  it('shows an answered prompt read-only, even when answered elsewhere', () => {
    render(<PromptBody content={prompt({ state: 'answered', answer: { values: { strategy: 'Big bang', notes: 'vite' }, at: '2026-12-10T08:00:00Z' } })} card="ask" board="main" />);
    expect(screen.getByText('Big bang')).toBeTruthy();
    expect(screen.getByText('vite')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(1);
    cleanup();
    render(<PromptBody content={prompt({ state: 'answered' })} card="ask" />);
    expect(screen.getByText('La réponse a été donnée ailleurs.')).toBeTruthy();
  });

  it('is disabled on a wall and without a board to post to', () => {
    render(<PromptBody content={prompt()} card="ask" board="main" isWall />);
    expect(screen.getByText('Répondez depuis la page du board, pas depuis le mur.')).toBeTruthy();
    cleanup();
    render(<PromptBody content={prompt()} card="ask" />);
    expect(screen.getByText('Ce formulaire ne peut pas être envoyé ici.')).toBeTruthy();
  });

  it('uses a dropdown for many options, checkboxes for several and a number field', async () => {
    const many: Prompt['fields'] = [
      { id: 'city', kind: 'choice', label: 'Ville', options: ['A', 'B', 'C', 'D', 'E', 'F'] },
      { id: 'envs', kind: 'choice', label: 'Environnements', options: ['dev', 'prod'], multiple: true },
      { id: 'n', kind: 'number', label: 'Heures', min: 1, max: 5 },
      { id: 't', kind: 'text', label: 'Texte' },
    ];
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    render(<PromptBody content={prompt({ fields: many, submitLabel: 'Valider' })} card="ask" board="main" />);
    expect(screen.getByRole('combobox', { name: /Ville/ })).toBeTruthy();
    act(() => fireEvent.click(screen.getByRole('checkbox', { name: 'prod' })));
    const hours = screen.getByRole('spinbutton', { name: /Heures/ }) as HTMLInputElement;
    act(() => {
      fireEvent.change(hours, { target: { value: '3' } });
      fireEvent.blur(hours);
    });
    act(() => fireEvent.change(screen.getByRole('textbox', { name: /Texte/ }), { target: { value: 'ok' } }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Valider' })));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ values: { envs: ['prod'], n: 3, t: 'ok' } });
    // The route answered without the stored card: the sent values are shown.
    await waitFor(() => expect(screen.getByText('prod')).toBeTruthy());
  });
});

describe('helpers', () => {
  it('formats answers as the user would say them', () => {
    expect(formatValue(fields[1], false)).toBe('Non');
    expect(formatValue(undefined, ['a', 'b'])).toBe('a, b');
    expect(formatValue(undefined, 1234.5)).toMatch(/^1\s234,5$/);
    expect(formatValue(undefined, 'x')).toBe('x');
    expect(formatValue(fields[2], [])).toBe('—');
  });

  it('leaves empty optional values out', () => {
    expect(collectValues(fields, { strategy: 'Big bang', ok: false, notes: '' })).toEqual({ strategy: 'Big bang', ok: false });
  });

  it('falls back to the sent values when the reply has no card', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }));
    const result = await postAnswer('main', 'ask', { strategy: 'Big bang' });
    expect(result.ok && result.answer.values).toEqual({ strategy: 'Big bang' });
  });
});
