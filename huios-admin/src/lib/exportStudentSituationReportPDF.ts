import { exportReportPDF, REPORT_COLORS } from './pdf/reportPDF';

export interface StudentSituationPDFRow {
  studentName: string;
  classesLabel: string;
  coursesLabel: string;
  avgGrade: string;
  financialStatus: string;
  overdueCount: number;
  overdueAmount: string;
}

export interface StudentSituationPDFData {
  generatedAt: Date;
  filters: {
    courseName: string;
    className: string;
    financialStatus: string;
    search: string;
  };
  stats: {
    total: number;
    emDia: number;
    emAtraso: number;
    overdueAmountFormatted: string;
  };
  rows: StudentSituationPDFRow[];
}

export async function exportStudentSituationReportPDF(
  data: StudentSituationPDFData,
): Promise<void> {
  await exportReportPDF({
    title: 'Situação dos Alunos',
    subtitle: 'Média geral das notas e situação financeira por aluno',
    fileName: 'relatorio-situacao-alunos',
    orientation: 'landscape',
    generatedAt: data.generatedAt,
    filters: [
      { label: 'Curso', value: data.filters.courseName },
      { label: 'Turma', value: data.filters.className },
      { label: 'Financeiro', value: data.filters.financialStatus },
      { label: 'Busca', value: data.filters.search },
    ],
    metrics: [
      { label: 'Alunos', value: data.stats.total, color: REPORT_COLORS.slate },
      { label: 'Em Dia', value: data.stats.emDia, color: REPORT_COLORS.green },
      { label: 'Em Atraso', value: data.stats.emAtraso, color: REPORT_COLORS.red },
      { label: 'Total em Atraso', value: data.stats.overdueAmountFormatted, color: REPORT_COLORS.amber },
    ],
    sections: [
      {
        kind: 'table',
        head: [
          'Aluno',
          'Turma / Curso',
          'Média Geral',
          'Financeiro',
          'Faturas Atrasadas',
          'Valor em Atraso',
        ],
        body: data.rows.map((row) => [
          row.studentName,
          row.coursesLabel !== '—' ? `${row.classesLabel} (${row.coursesLabel})` : row.classesLabel,
          row.avgGrade,
          row.financialStatus,
          row.overdueCount > 0 ? row.overdueCount : '—',
          row.overdueCount > 0 ? row.overdueAmount : '—',
        ]),
        columnStyles: {
          0: { cellWidth: 64 },
          1: { cellWidth: 74 },
          2: { halign: 'center', cellWidth: 26 },
          3: { halign: 'center', cellWidth: 32 },
          4: { halign: 'center', cellWidth: 32 },
          5: { halign: 'right', cellWidth: 34 },
        },
      },
    ],
  });
}