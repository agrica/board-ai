'use client';

import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import type { z } from 'zod';
import type { QuizContent } from '@/lib/board/schema';
import { MarkdownText, mayHoldMath } from './markdown-text';

type Quiz = z.infer<typeof QuizContent>;
type Question = Quiz['questions'][number];

function QuestionView({
  question,
  number,
  picked,
  isRevealed,
  onPick,
  onReveal,
}: {
  question: Question;
  number: number;
  picked: string | undefined;
  isRevealed: boolean;
  onPick: (choice: string) => void;
  onReveal: () => void;
}) {
  const isRight = picked !== undefined && picked === question.answer;
  return (
    <VStack gap={2} role="group" aria-label={`Question ${number}`}>
      <MarkdownText>{`**${number}.** ${question.prompt}`}</MarkdownText>
      {question.choices ? (
        <RadioList label={`Réponses de la question ${number}`} isLabelHidden value={picked ?? ''} onChange={onPick} isDisabled={isRevealed}>
          {question.choices.map((choice) => (
            <RadioListItem
              key={choice}
              value={choice}
              // A choice with a formula is typeset like the prompt; a plain one stays a plain label.
              label={mayHoldMath(choice) ? <MarkdownText>{choice}</MarkdownText> : choice}
              // The typeset label's text is KaTeX markup (or nothing until KaTeX loads): name the radio by its source, without the dollars.
              aria-label={mayHoldMath(choice) ? choice.replaceAll('$', '').trim() : undefined}
              endContent={isRevealed && choice === question.answer ? <StatusDot variant="success" label="Bonne réponse" /> : undefined}
            />
          ))}
        </RadioList>
      ) : null}
      {isRevealed ? (
        <VStack gap={1} role="status">
          <HStack gap={2} align="center">
            {picked !== undefined ? <StatusDot variant={isRight ? 'success' : 'error'} label={isRight ? 'Juste' : 'Faux'} /> : null}
            <Text weight="semibold">{picked === undefined ? 'Réponse' : isRight ? 'Juste' : 'Faux'}</Text>
          </HStack>
          <MarkdownText>{question.answer}</MarkdownText>
          {question.explanation ? <MarkdownText>{question.explanation}</MarkdownText> : null}
        </VStack>
      ) : (
        <HStack>
          <Button label="Voir la réponse" size="sm" variant="secondary" onClick={onReveal} />
        </HStack>
      )}
    </VStack>
  );
}

/**
 * Questions with reveal buttons. Choices and reveals are kept by question id, so Claude adding a question or fixing
 * a typo while the user works through the quiz does not reset their progress.
 */
export function QuizBody({ content }: { content: Quiz }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [current, setCurrent] = useState(0);
  const { questions } = content;
  const view = (q: Question, i: number) => (
    <QuestionView
      key={q.id}
      question={q}
      number={i + 1}
      picked={picked[q.id]}
      isRevealed={revealed[q.id] ?? false}
      onPick={(choice) => setPicked((p) => ({ ...p, [q.id]: choice }))}
      onReveal={() => setRevealed((r) => ({ ...r, [q.id]: true }))}
    />
  );
  if (content.reveal !== 'one-by-one') return <VStack gap={4}>{questions.map(view)}</VStack>;
  // A quiz shortened by a live patch must not leave the user past its end.
  const at = Math.min(current, questions.length - 1);
  const score = questions.filter((q) => revealed[q.id] && picked[q.id] === q.answer).length;
  return (
    <VStack gap={3}>
      <Text type="supporting" color="secondary">{`Question ${at + 1} sur ${questions.length}${questions.some((q) => q.choices) ? ` · ${score} juste${score > 1 ? 's' : ''}` : ''}`}</Text>
      {view(questions[at]!, at)}
      <HStack gap={2} justify="between">
        <Button label="Précédente" size="sm" variant="ghost" isDisabled={at === 0} onClick={() => setCurrent(at - 1)} />
        <Button label="Suivante" size="sm" variant="secondary" isDisabled={at >= questions.length - 1} onClick={() => setCurrent(at + 1)} />
      </HStack>
    </VStack>
  );
}
