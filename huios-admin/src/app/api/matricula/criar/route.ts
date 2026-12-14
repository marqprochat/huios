import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { matricularGrupo, PersonInput } from '@/lib/enrollment';
import { friendlyDbErrorMessage } from '@/lib/student-identity';

export const dynamic = 'force-dynamic';

interface Body {
  classId: string;
  churchSlug?: string | null;
  churchId?: string | null;
  isFamily?: boolean;
  family?: { name?: string; responsibleName?: string; responsiblePhone?: string } | null;
  people: PersonInput[];
  couponCode?: string | null;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Body;

    if (!body.classId) return NextResponse.json({ error: 'Turma não informada.' }, { status: 400 });
    const people = (body.people || []).filter(p => p?.name?.trim() && p?.email?.trim());
    if (people.length === 0) return NextResponse.json({ error: 'Informe ao menos uma pessoa com nome e e-mail.' }, { status: 400 });

    // Resolve church via slug (link exclusivo) ou id.
    let churchId: string | null = body.churchId ?? null;
    if (body.churchSlug) {
      const church = await (prisma as any).church.findUnique({ where: { publicSlug: body.churchSlug } });
      if (!church || !church.isActive) return NextResponse.json({ error: 'Link de igreja inválido.' }, { status: 404 });
      churchId = church.id;
    }

    const isFamily = !!body.isFamily && people.length > 0;
    const familyName = body.family?.name?.trim() || people[0].name.split(' ').slice(-1)[0] || 'Família';

    const result = await matricularGrupo({
      classId: body.classId,
      origin: 'PUBLIC_LINK',
      churchId,
      people,
      family: isFamily
        ? { name: familyName, responsibleName: body.family?.responsibleName, responsiblePhone: body.family?.responsiblePhone }
        : null,
      couponCode: body.couponCode ?? null,
    });

    // Monta resumo para a tela de sucesso. Destaca a taxa de matrícula (se
    // houver) como a cobrança a pagar agora; as mensalidades ficam para o portal.
    const summary = [] as {
      studentName: string;
      matchedBy: 'email' | 'cpf' | 'new';
      loginEmailMasked: string | null;
      hasLogin: boolean;
      tier: string;
      monthlyAmount: number;
      discountedMonthlyAmount: number;
      appliedCouponCode: string | null;
      enrollmentFeeTransactionId: string | null;
      enrollmentFeeAmount: number | null;
    }[];
    // Os resultados vêm na mesma ordem das pessoas enviadas. O nome mostrado é o que a pessoa
    // digitou: a resposta pública nunca devolve dados do cadastro existente (LGPD).
    for (const [i, en] of result.enrollments.entries()) {
      const feeTx = await (prisma as any).financialTransaction.findFirst({
        where: { enrollmentId: en.enrollmentId, description: { startsWith: 'Taxa de matrícula' } },
        select: { id: true, amount: true },
      });
      summary.push({
        studentName: people[i]?.name?.trim() ?? '',
        matchedBy: en.matchedBy,
        loginEmailMasked: en.matchedBy === 'cpf' ? en.loginEmailMasked : null,
        hasLogin: en.matchedBy === 'cpf' ? en.hasLogin : true,
        tier: en.tier,
        monthlyAmount: en.monthlyAmount,
        discountedMonthlyAmount: en.discountedMonthlyAmount,
        appliedCouponCode: en.appliedCouponCode,
        enrollmentFeeTransactionId: feeTx?.id ?? null,
        enrollmentFeeAmount: feeTx?.amount ?? null,
      });
    }

    return NextResponse.json({ success: true, summary });
  } catch (error: any) {
    console.error('Erro na matrícula pública:', error);
    // Erros do banco (ex.: P2002) viram mensagem amigável; o texto cru do Prisma nunca vai para a tela.
    const message = friendlyDbErrorMessage(error) ?? error?.message ?? 'Erro ao processar matrícula.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
