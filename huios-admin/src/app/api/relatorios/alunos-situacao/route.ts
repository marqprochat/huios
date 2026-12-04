import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  AuthenticationRequiredError,
  ForbiddenError,
  requirePermission,
} from '@/lib/permissions/server';
import {
  buildStudentSituationRows,
  type FinancialSituationStatus,
} from '@/lib/studentSituationReport';

export const dynamic = 'force-dynamic';

const VALID_FINANCIAL_STATUSES = new Set<FinancialSituationStatus>(['EM_ATRASO', 'EM_DIA']);

export async function GET(req: Request) {
  try {
    await requirePermission('relatorios.visualizar');
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 401 });
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    return NextResponse.json({ error: 'Não autorizado' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const courseId = searchParams.get('courseId')?.trim() || undefined;
    const classId = searchParams.get('classId')?.trim() || undefined;
    const rawFinancialStatus = searchParams.get('financialStatus')?.trim() || '';

    if (
      rawFinancialStatus &&
      !VALID_FINANCIAL_STATUSES.has(rawFinancialStatus as FinancialSituationStatus)
    ) {
      return NextResponse.json(
        { error: 'Filtro de situação financeira inválido.' },
        { status: 400 },
      );
    }

    const financialStatus = (rawFinancialStatus || undefined) as
      | FinancialSituationStatus
      | undefined;

    const studentWhere =
      courseId || classId
        ? {
            enrollments: {
              some: {
                ...(classId ? { classId } : {}),
                ...(courseId ? { class: { courseId } } : {}),
              },
            },
          }
        : undefined;

    const [courses, classes, students] = await Promise.all([
      prisma.course.findMany({
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.courseClass.findMany({
        select: {
          id: true,
          name: true,
          courseId: true,
          course: { select: { id: true, name: true } },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.student.findMany({
        where: studentWhere,
        select: {
          id: true,
          name: true,
          email: true,
          enrollments: {
            select: {
              status: true,
              class: {
                select: {
                  id: true,
                  name: true,
                  courseId: true,
                  course: { select: { id: true, name: true } },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
          grades: {
            select: {
              score: true,
              weight: true,
            },
          },
          financialTransactions: {
            where: {
              type: 'RECEITA',
              status: { in: ['PENDENTE', 'VENCIDO'] },
            },
            select: {
              type: true,
              status: true,
              dueDate: true,
              amount: true,
            },
          },
        },
        orderBy: { name: 'asc' },
      }),
    ]);

    const rows = buildStudentSituationRows(students, {
      courseId,
      classId,
      financialStatus,
    });

    return NextResponse.json({ rows, courses, classes });
  } catch (error) {
    console.error('Erro ao gerar relatório de situação dos alunos:', error);
    return NextResponse.json(
      { error: 'Não foi possível carregar os dados do relatório.' },
      { status: 500 },
    );
  }
}