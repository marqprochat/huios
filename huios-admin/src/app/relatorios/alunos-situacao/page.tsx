'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { exportCSV } from '@/lib/exportCSV';
import { exportStudentSituationReportPDF } from '@/lib/exportStudentSituationReportPDF';

interface Row {
  studentId: string;
  studentName: string;
  studentEmail: string | null;
  classesLabel: string;
  coursesLabel: string;
  avgGrade: number | null;
  gradesCount: number;
  financialStatus: 'EM_ATRASO' | 'EM_DIA';
  overdueCount: number;
  overdueAmount: number;
}

interface CourseOption {
  id: string;
  name: string;
}

interface ClassOption {
  id: string;
  name: string;
  courseId: string;
  course: { id: string; name: string };
}

const FINANCIAL_STATUS_CONFIG: Record<
  'EM_ATRASO' | 'EM_DIA',
  { label: string; color: string; bg: string }
> = {
  EM_ATRASO: {
    label: 'Em atraso',
    color: 'text-red-700 dark:text-red-400',
    bg: 'bg-red-100 dark:bg-red-900/30',
  },
  EM_DIA: {
    label: 'Em dia',
    color: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-100 dark:bg-emerald-900/30',
  },
};

const fmtCurrency = (value: number) =>
  value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export default function RelatorioAlunosSituacaoPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingPDF, setExportingPDF] = useState(false);

  const [courseId, setCourseId] = useState('');
  const [classId, setClassId] = useState('');
  const [financialStatus, setFinancialStatus] = useState('');
  const [search, setSearch] = useState('');

  const availableClasses = useMemo(
    () => (courseId ? classes.filter((c) => c.courseId === courseId) : classes),
    [classes, courseId],
  );

  const handleCourseChange = (nextCourseId: string) => {
    setCourseId(nextCourseId);
    if (nextCourseId && classId) {
      const stillValid = classes.some((c) => c.id === classId && c.courseId === nextCourseId);
      if (!stillValid) setClassId('');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const p = new URLSearchParams();
    if (courseId) p.set('courseId', courseId);
    if (classId) p.set('classId', classId);
    if (financialStatus) p.set('financialStatus', financialStatus);

    setLoading(true);
    setError(null);

    fetch(`/api/relatorios/alunos-situacao?${p.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || 'Não foi possível carregar o relatório.');
        }
        setRows(data.rows ?? []);
        setCourses(data.courses ?? []);
        setClasses(data.classes ?? []);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.error('Erro ao carregar relatório de situação dos alunos:', err);
        setError(err instanceof Error ? err.message : 'Erro ao carregar dados.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [courseId, classId, financialStatus]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        (r.studentEmail && r.studentEmail.toLowerCase().includes(q)) ||
        r.classesLabel.toLowerCase().includes(q) ||
        r.coursesLabel.toLowerCase().includes(q),
    );
  }, [rows, search]);

  const stats = useMemo(() => {
    const emAtrasoRows = filtered.filter((r) => r.financialStatus === 'EM_ATRASO');
    const totalOverdueCents = emAtrasoRows.reduce(
      (sum, r) => sum + Math.round(r.overdueAmount * 100),
      0,
    );

    return {
      total: filtered.length,
      emDia: filtered.length - emAtrasoRows.length,
      emAtraso: emAtrasoRows.length,
      overdueAmount: totalOverdueCents / 100,
    };
  }, [filtered]);

  const handleExportCSV = () => {
    exportCSV(
      'situacao-alunos',
      [
        'Aluno',
        'E-mail',
        'Curso',
        'Turma',
        'Média Geral',
        'Situação Financeira',
        'Faturas em Atraso',
        'Valor em Atraso',
      ],
      filtered.map((row) => [
        row.studentName,
        row.studentEmail ?? '—',
        row.coursesLabel,
        row.classesLabel,
        row.avgGrade !== null ? row.avgGrade.toFixed(1) : '—',
        FINANCIAL_STATUS_CONFIG[row.financialStatus].label,
        row.overdueCount,
        row.overdueCount > 0 ? fmtCurrency(row.overdueAmount) : 'R$ 0,00',
      ]),
    );
  };

  const handleExportPDF = async () => {
    setExportingPDF(true);
    try {
      const selectedCourse = courses.find((c) => c.id === courseId);
      const selectedClass = classes.find((c) => c.id === classId);
      const financialLabel =
        financialStatus === 'EM_ATRASO'
          ? 'Em atraso'
          : financialStatus === 'EM_DIA'
            ? 'Em dia'
            : 'Todas';

      await exportStudentSituationReportPDF({
        generatedAt: new Date(),
        filters: {
          courseName: selectedCourse ? selectedCourse.name : 'Todos',
          className: selectedClass
            ? `${selectedClass.name} — ${selectedClass.course.name}`
            : 'Todas',
          financialStatus: financialLabel,
          search: search.trim() || 'Não informada',
        },
        stats: {
          total: stats.total,
          emDia: stats.emDia,
          emAtraso: stats.emAtraso,
          overdueAmountFormatted: fmtCurrency(stats.overdueAmount),
        },
        rows: filtered.map((row) => ({
          studentName: row.studentName,
          classesLabel: row.classesLabel,
          coursesLabel: row.coursesLabel,
          avgGrade: row.avgGrade !== null ? row.avgGrade.toFixed(1) : '—',
          financialStatus: FINANCIAL_STATUS_CONFIG[row.financialStatus].label,
          overdueCount: row.overdueCount,
          overdueAmount: fmtCurrency(row.overdueAmount),
        })),
      });
    } finally {
      setExportingPDF(false);
    }
  };

  return (
    <div className="max-w-[1600px] mx-auto p-4 lg:p-8 space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <Link href="/relatorios" className="text-slate-400 hover:text-primary transition-colors">
            <span className="material-symbols-outlined">arrow_back</span>
          </Link>
          <div>
            <h2 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              Situação dos Alunos
            </h2>
            <p className="text-slate-500 dark:text-slate-400 text-sm">
              Média geral das notas lançadas e situação financeira por aluno
            </p>
          </div>
        </div>

        {filtered.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-sm font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-all cursor-pointer"
            >
              <span className="material-symbols-outlined text-sm">download</span>
              Exportar CSV
            </button>
            <button
              onClick={handleExportPDF}
              disabled={exportingPDF}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-white text-sm font-bold hover:opacity-90 transition-all disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              <span className="material-symbols-outlined text-sm">picture_as_pdf</span>
              {exportingPDF ? 'Gerando PDF...' : 'Exportar PDF'}
            </button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="filter-course" className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5">
              Curso
            </label>
            <select
              id="filter-course"
              value={courseId}
              onChange={(e) => handleCourseChange(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">Todos</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-class" className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5">
              Turma
            </label>
            <select
              id="filter-class"
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">Todas</option>
              {availableClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.course.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-financial" className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5">
              Situação Financeira
            </label>
            <select
              id="filter-financial"
              value={financialStatus}
              onChange={(e) => setFinancialStatus(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">Todas</option>
              <option value="EM_ATRASO">Em atraso</option>
              <option value="EM_DIA">Em dia</option>
            </select>
          </div>

          <div>
            <label htmlFor="filter-search" className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5">
              Buscar
            </label>
            <input
              id="filter-search"
              type="text"
              placeholder="Nome, e-mail, curso ou turma..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Alunos', value: stats.total, color: 'text-slate-700 dark:text-white' },
          { label: 'Em Dia', value: stats.emDia, color: 'text-emerald-600' },
          { label: 'Em Atraso', value: stats.emAtraso, color: 'text-red-600' },
          {
            label: 'Total em Atraso',
            value: fmtCurrency(stats.overdueAmount),
            color: stats.overdueAmount > 0 ? 'text-red-600' : 'text-slate-500',
          },
        ].map((c) => (
          <div
            key={c.label}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5"
          >
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              {c.label}
            </p>
            <p className={`text-3xl font-black mt-1 ${c.color}`}>{c.value}</p>
          </div>
        ))}
      </div>

      {/* Content */}
      {loading ? (
        <div className="text-center py-16">
          <span className="material-symbols-outlined text-4xl animate-spin text-primary">
            refresh
          </span>
        </div>
      ) : error ? (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-2xl p-6 text-center text-red-700 dark:text-red-300">
          <span className="material-symbols-outlined text-4xl mb-2">error</span>
          <p className="font-bold">{error}</p>
        </div>
      ) : filtered.length > 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-5 border-b border-slate-100 dark:border-slate-800">
            <h3 className="font-bold text-slate-800 dark:text-white">
              {filtered.length} aluno{filtered.length !== 1 ? 's' : ''}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Clique na linha para ver o perfil completo do aluno
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[700px]">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  {['Aluno', 'Turma / Curso', 'Média Geral', 'Financeiro'].map((h) => (
                    <th
                      key={h}
                      className="px-5 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-500"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((row) => {
                  const fin = FINANCIAL_STATUS_CONFIG[row.financialStatus];
                  return (
                    <tr
                      key={row.studentId}
                      onClick={() => router.push(`/alunos/${row.studentId}`)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/30 cursor-pointer transition-colors"
                    >
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-slate-800 dark:text-white">
                          {row.studentName}
                        </p>
                        {row.studentEmail && (
                          <p className="text-xs text-slate-400">{row.studentEmail}</p>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                          {row.classesLabel}
                        </p>
                        {row.coursesLabel !== '—' && (
                          <p className="text-xs text-slate-400">{row.coursesLabel}</p>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        {row.avgGrade !== null ? (
                          <span
                            className={`text-lg font-black ${
                              row.avgGrade >= 7 ? 'text-emerald-600' : 'text-red-600'
                            }`}
                          >
                            {row.avgGrade.toFixed(1)}
                          </span>
                        ) : (
                          <span className="text-slate-300 font-bold">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-full text-xs font-bold ${fin.bg} ${fin.color}`}
                        >
                          {fin.label}
                        </span>
                        {row.financialStatus === 'EM_ATRASO' && (
                          <p className="text-[11px] text-red-600 dark:text-red-400 font-semibold mt-1">
                            {row.overdueCount} fatura{row.overdueCount !== 1 ? 's' : ''} •{' '}
                            {fmtCurrency(row.overdueAmount)}
                          </p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="text-center py-16 text-slate-400">
          <span className="material-symbols-outlined text-5xl mb-3">fact_check</span>
          <p>Nenhum aluno encontrado com os filtros selecionados</p>
        </div>
      )}
    </div>
  );
}