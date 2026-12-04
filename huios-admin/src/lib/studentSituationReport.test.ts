import assert from 'node:assert/strict';
import test from 'node:test';

import { brToday } from './date-utils.ts';
import {
  buildStudentSituationRows,
  calculateStudentOverallAverage,
  isReceivableOverdue,
  summarizeStudentFinancialSituation,
  type StudentSituationSource,
} from './studentSituationReport.ts';

test('calculateStudentOverallAverage returns null when student has no grades', () => {
  assert.equal(calculateStudentOverallAverage([]), null);
});

test('calculateStudentOverallAverage computes weighted average rounded to 1 decimal place', () => {
  assert.equal(
    calculateStudentOverallAverage([
      { score: 8.5, weight: 1 },
      { score: 7.2, weight: 1 },
    ]),
    7.9,
  );

  // Peso 2 na nota 9.0 e peso 1 na nota 6.0 => (18 + 6) / 3 = 8.0
  assert.equal(
    calculateStudentOverallAverage([
      { score: 9.0, weight: 2 },
      { score: 6.0, weight: 1 },
    ]),
    8.0,
  );

  // Arredondamento padrão para 1 casa decimal
  assert.equal(
    calculateStudentOverallAverage([
      { score: 7.24, weight: 1 },
      { score: 7.25, weight: 1 },
    ]),
    7.2,
  );
});

test('calculateStudentOverallAverage falls back to simple mean if weights are zero', () => {
  assert.equal(
    calculateStudentOverallAverage([
      { score: 8, weight: 0 },
      { score: 6, weight: 0 },
    ]),
    7,
  );
});

test('isReceivableOverdue detects pending invoices due before today and explicit VENCIDO', () => {
  const today = '2026-12-02';

  // Pendente com vencimento anterior a hoje -> atrasada
  assert.equal(
    isReceivableOverdue(
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-12-01T12:00:00.000Z', amount: 150 },
      today,
    ),
    true,
  );

  // Pendente que vence hoje -> ainda em dia
  assert.equal(
    isReceivableOverdue(
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-12-02T00:00:00.000Z', amount: 150 },
      today,
    ),
    false,
  );

  // Pendente futura -> em dia
  assert.equal(
    isReceivableOverdue(
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-12-10T12:00:00.000Z', amount: 150 },
      today,
    ),
    false,
  );

  // Status VENCIDO explícito -> atrasada
  assert.equal(
    isReceivableOverdue(
      { type: 'RECEITA', status: 'VENCIDO', dueDate: '2026-12-02T12:00:00.000Z', amount: 200 },
      today,
    ),
    true,
  );

  // Pagas, canceladas ou isentas não contam como atraso mesmo com data passada
  for (const status of ['PAGO', 'CANCELADO', 'ISENTO']) {
    assert.equal(
      isReceivableOverdue(
        { type: 'RECEITA', status, dueDate: '2026-10-01T12:00:00.000Z', amount: 150 },
        today,
      ),
      false,
    );
  }

  // Despesas nunca entram como fatura do aluno
  assert.equal(
    isReceivableOverdue(
      { type: 'DESPESA', status: 'VENCIDO', dueDate: '2026-10-01T12:00:00.000Z', amount: 150 },
      today,
    ),
    false,
  );
});

test('isReceivableOverdue respects Brasilia civil date near midnight UTC', () => {
  // 2026-12-02 23:30 BRT = 2026-12-03 02:30 UTC
  const lateNightBRT = new Date('2026-12-03T02:30:00.000Z');
  const todayBRT = brToday(lateNightBRT);
  assert.equal(todayBRT, '2026-12-02');

  assert.equal(
    isReceivableOverdue(
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-12-02T00:00:00.000Z', amount: 100 },
      todayBRT,
    ),
    false,
  );
});

test('summarizeStudentFinancialSituation counts overdue invoices and sums amount without float drift', () => {
  const summary = summarizeStudentFinancialSituation(
    [
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-11-10T12:00:00.000Z', amount: 100.1 },
      { type: 'RECEITA', status: 'VENCIDO', dueDate: '2026-10-10T12:00:00.000Z', amount: 200.2 },
      { type: 'RECEITA', status: 'PAGO', dueDate: '2026-09-10T12:00:00.000Z', amount: 500 },
      { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-12-02T12:00:00.000Z', amount: 150 },
    ],
    '2026-12-02',
  );

  assert.deepEqual(summary, {
    financialStatus: 'EM_ATRASO',
    overdueCount: 2,
    overdueAmount: 300.3,
  });

  const clean = summarizeStudentFinancialSituation(
    [{ type: 'RECEITA', status: 'PAGO', dueDate: '2026-11-10T12:00:00.000Z', amount: 150 }],
    '2026-12-02',
  );

  assert.deepEqual(clean, {
    financialStatus: 'EM_DIA',
    overdueCount: 0,
    overdueAmount: 0,
  });
});

test('buildStudentSituationRows produces one row per student and applies course, class and financial filters', () => {
  const students: StudentSituationSource[] = [
    {
      id: 'st-1',
      name: 'Ana Silva',
      email: 'ana@example.com',
      enrollments: [
        {
          status: 'CURSANDO',
          class: { id: 'cls-1', name: 'Turma A', courseId: 'crs-1', course: { id: 'crs-1', name: 'Teologia' } },
        },
        {
          status: 'APROVADO',
          class: { id: 'cls-2', name: 'Turma B', courseId: 'crs-2', course: { id: 'crs-2', name: 'Liderança' } },
        },
      ],
      grades: [
        { score: 9.0, weight: 1 },
        { score: 8.0, weight: 1 },
      ],
      financialTransactions: [
        { type: 'RECEITA', status: 'PENDENTE', dueDate: '2026-11-05T12:00:00.000Z', amount: 250 },
      ],
    },
    {
      id: 'st-2',
      name: 'Bruno Souza',
      email: null,
      enrollments: [
        {
          status: 'CURSANDO',
          class: { id: 'cls-1', name: 'Turma A', courseId: 'crs-1', course: { id: 'crs-1', name: 'Teologia' } },
        },
      ],
      grades: [],
      financialTransactions: [],
    },
  ];

  const all = buildStudentSituationRows(students, { todayCivilDate: '2026-12-02' });
  assert.equal(all.length, 2);
  assert.equal(all[0].classesLabel, 'Turma A, Turma B');
  assert.equal(all[0].avgGrade, 8.5);
  assert.equal(all[0].financialStatus, 'EM_ATRASO');
  assert.equal(all[1].avgGrade, null);
  assert.equal(all[1].financialStatus, 'EM_DIA');

  const onlyCourse2 = buildStudentSituationRows(students, {
    courseId: 'crs-2',
    todayCivilDate: '2026-12-02',
  });
  assert.equal(onlyCourse2.length, 1);
  assert.equal(onlyCourse2[0].studentId, 'st-1');
  assert.equal(onlyCourse2[0].classesLabel, 'Turma B');

  const onlyEmDia = buildStudentSituationRows(students, {
    financialStatus: 'EM_DIA',
    todayCivilDate: '2026-12-02',
  });
  assert.equal(onlyEmDia.length, 1);
  assert.equal(onlyEmDia[0].studentId, 'st-2');
});