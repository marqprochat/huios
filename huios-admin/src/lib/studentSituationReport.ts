import { brToday, toCivilDateInput } from './date-utils.ts';

export type FinancialSituationStatus = 'EM_ATRASO' | 'EM_DIA';

export interface GradeInput {
  score: number;
  weight?: number | null;
}

export interface ReceivableInput {
  type?: string | null;
  status: string;
  dueDate: Date | string;
  amount: number;
}

export interface StudentFinancialSummary {
  financialStatus: FinancialSituationStatus;
  overdueCount: number;
  overdueAmount: number;
}

export interface StudentEnrollmentInput {
  status: string;
  class: {
    id: string;
    name: string;
    courseId: string;
    course: {
      id: string;
      name: string;
    };
  };
}

export interface StudentSituationSource {
  id: string;
  name: string;
  email: string | null;
  enrollments: StudentEnrollmentInput[];
  grades: GradeInput[];
  financialTransactions: ReceivableInput[];
}

export interface StudentSituationRow {
  studentId: string;
  studentName: string;
  studentEmail: string | null;
  classesLabel: string;
  coursesLabel: string;
  avgGrade: number | null;
  gradesCount: number;
  financialStatus: FinancialSituationStatus;
  overdueCount: number;
  overdueAmount: number;
}

export interface StudentSituationFilters {
  courseId?: string;
  classId?: string;
  financialStatus?: FinancialSituationStatus | '';
  todayCivilDate?: string;
}

/**
 * Calcula a média geral das notas lançadas do aluno.
 * Usa média ponderada pelos pesos (coerente com o boletim e o relatório de alunos)
 * e arredonda para 1 casa decimal. Retorna null quando não há notas lançadas.
 */
export function calculateStudentOverallAverage(grades: readonly GradeInput[]): number | null {
  if (grades.length === 0) return null;

  let weightedSum = 0;
  let totalWeight = 0;

  for (const grade of grades) {
    const weight = grade.weight ?? 1;
    if (weight > 0) {
      weightedSum += grade.score * weight;
      totalWeight += weight;
    }
  }

  const rawAverage =
    totalWeight > 0
      ? weightedSum / totalWeight
      : grades.reduce((sum, grade) => sum + grade.score, 0) / grades.length;

  return Math.round(rawAverage * 10) / 10;
}

/**
 * Verifica se uma conta a receber está vencida antes da data civil de hoje (Brasília)
 * e ainda não foi paga, cancelada ou isentada.
 */
export function isReceivableOverdue(
  transaction: ReceivableInput,
  todayCivilDate: string = brToday(),
): boolean {
  if (transaction.type && transaction.type !== 'RECEITA') return false;
  if (
    transaction.status === 'PAGO' ||
    transaction.status === 'CANCELADO' ||
    transaction.status === 'ISENTO'
  ) {
    return false;
  }
  if (transaction.status === 'VENCIDO') return true;
  if (transaction.status !== 'PENDENTE') return false;

  const dueCivilDate = toCivilDateInput(transaction.dueDate);
  if (!dueCivilDate) return false;

  return dueCivilDate < todayCivilDate;
}

/**
 * Consolida a situação financeira de um aluno a partir das suas contas a receber.
 */
export function summarizeStudentFinancialSituation(
  transactions: readonly ReceivableInput[],
  todayCivilDate: string = brToday(),
): StudentFinancialSummary {
  let overdueCount = 0;
  let overdueCents = 0;

  for (const tx of transactions) {
    if (isReceivableOverdue(tx, todayCivilDate)) {
      overdueCount += 1;
      overdueCents += Math.round(tx.amount * 100);
    }
  }

  return {
    financialStatus: overdueCount > 0 ? 'EM_ATRASO' : 'EM_DIA',
    overdueCount,
    overdueAmount: overdueCents / 100,
  };
}

/**
 * Gera uma linha por aluno aplicando filtros de curso, turma e situação financeira.
 */
export function buildStudentSituationRows(
  students: readonly StudentSituationSource[],
  filters: StudentSituationFilters = {},
): StudentSituationRow[] {
  const todayCivilDate = filters.todayCivilDate ?? brToday();
  const { courseId, classId, financialStatus } = filters;

  const rows: StudentSituationRow[] = [];

  for (const student of students) {
    const matchingEnrollments = student.enrollments.filter((enrollment) => {
      if (courseId && enrollment.class.courseId !== courseId) return false;
      if (classId && enrollment.class.id !== classId) return false;
      return true;
    });

    if ((courseId || classId) && matchingEnrollments.length === 0) {
      continue;
    }

    const enrollmentsForDisplay =
      matchingEnrollments.length > 0 ? matchingEnrollments : student.enrollments;

    const uniqueClasses = Array.from(
      new Set(enrollmentsForDisplay.map((e) => e.class.name).filter(Boolean)),
    );
    const uniqueCourses = Array.from(
      new Set(enrollmentsForDisplay.map((e) => e.class.course.name).filter(Boolean)),
    );

    const financial = summarizeStudentFinancialSituation(
      student.financialTransactions,
      todayCivilDate,
    );

    if (financialStatus && financial.financialStatus !== financialStatus) {
      continue;
    }

    rows.push({
      studentId: student.id,
      studentName: student.name,
      studentEmail: student.email,
      classesLabel: uniqueClasses.length > 0 ? uniqueClasses.join(', ') : 'Sem matrícula',
      coursesLabel: uniqueCourses.length > 0 ? uniqueCourses.join(', ') : '—',
      avgGrade: calculateStudentOverallAverage(student.grades),
      gradesCount: student.grades.length,
      financialStatus: financial.financialStatus,
      overdueCount: financial.overdueCount,
      overdueAmount: financial.overdueAmount,
    });
  }

  return rows;
}