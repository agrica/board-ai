// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { QuizContent } from '@/lib/board/schema';
import { QuizBody } from './quiz';

afterEach(cleanup);

type Quiz = z.infer<typeof QuizContent>;
const questions: Quiz['questions'] = [
  { id: 'q1', prompt: 'Capitale de la France ?', choices: ['Lyon', 'Paris'], answer: 'Paris', explanation: 'Depuis longtemps.' },
  { id: 'q2', prompt: 'Pourquoi le ciel est bleu ?', answer: 'Diffusion Rayleigh' },
  { id: 'q3', prompt: '2 + 2 ?', choices: ['3', '4'], answer: '4' },
];
const click = (name: string, nth = 0) => act(() => fireEvent.click(screen.getAllByRole('button', { name })[nth]!));

describe('QuizBody', () => {
  it('shows every question with its own reveal button and grades the pick', () => {
    render(<QuizBody content={{ type: 'quiz', questions }} />);
    expect(screen.getAllByRole('button', { name: 'Voir la réponse' })).toHaveLength(3);
    act(() => fireEvent.click(screen.getByRole('radio', { name: 'Lyon' })));
    click('Voir la réponse');
    expect(screen.getByText('Faux')).toBeTruthy();
    expect(screen.getByText('Depuis longtemps.')).toBeTruthy();
    expect(screen.getByLabelText('Bonne réponse')).toBeTruthy();
    // An open question just reveals its answer.
    click('Voir la réponse');
    expect(screen.getByText('Diffusion Rayleigh')).toBeTruthy();
    expect(screen.getByText('Réponse')).toBeTruthy();
    act(() => fireEvent.click(screen.getByRole('radio', { name: '4' })));
    click('Voir la réponse');
    expect(screen.getByText('Juste')).toBeTruthy();
  });

  it('typesets a choice that holds a formula instead of showing its dollars', () => {
    render(<QuizBody content={{ type: 'quiz', questions: [{ id: 'm', prompt: 'Dérivée de $x^2$ ?', choices: ['$2x$', 'x'], answer: '$2x$' }] }} />);
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.queryByText('$2x$')).toBeNull();
    expect(screen.getByRole('radio', { name: 'x' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '2x' })).toBeTruthy();
  });

  it('goes one question at a time with a score, and survives a shortened quiz', () => {
    const { rerender } = render(<QuizBody content={{ type: 'quiz', reveal: 'one-by-one', questions }} />);
    expect(screen.getByText('Question 1 sur 3 · 0 juste')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Précédente' }).getAttribute('aria-disabled') === 'true' || screen.getByRole('button', { name: 'Précédente' }).hasAttribute('disabled')).toBe(true);
    act(() => fireEvent.click(screen.getByRole('radio', { name: 'Paris' })));
    click('Voir la réponse');
    expect(screen.getByText('Question 1 sur 3 · 1 juste')).toBeTruthy();
    click('Suivante');
    click('Suivante');
    expect(screen.getByText('2 + 2 ?')).toBeTruthy();
    rerender(<QuizBody content={{ type: 'quiz', reveal: 'one-by-one', questions: questions.slice(0, 2) }} />);
    expect(screen.getByText('Question 2 sur 2 · 1 juste')).toBeTruthy();
    click('Précédente');
    expect(screen.getByText('Capitale de la France ?', { exact: false })).toBeTruthy();
    // The reveal is kept by question id.
    expect(screen.getByText('Juste')).toBeTruthy();
  });

  it('counts no score for a quiz without choices', () => {
    render(<QuizBody content={{ type: 'quiz', reveal: 'one-by-one', questions: [questions[1]!] }} />);
    expect(screen.getByText('Question 1 sur 1')).toBeTruthy();
  });
});
