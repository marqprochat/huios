// Lógica compartilhada de matrícula (admin manual + link público).
// Não é um arquivo 'use server': são helpers reutilizáveis chamados por
// server actions e route handlers.

import prisma from './prisma';
import { hashPassword } from './auth';
import { resolveMonthlyPrice, PriceTier, CoursePriceTiers } from './pricing';
import { cpfStoredVariants, duplicateCpfMessage, duplicateEmailMessage, ensureStudentAndUserWith } from './student-identity.ts';
import type { StudentDb, StudentIdentityPerson, StudentMatch, StudentRow } from './student-identity.ts';
import { CouponEffect, discountedMonthly, redeemCoupon, validateCoupon } from './coupons';

/** Vencimento de mensalidade: sempre dia 10 do mês, independente da data de inscrição. */
function mensalidadeDueDate(base: Date, monthsAhead: number): Date {
  const d = new Date(base);
  d.setDate(1); // evita overflow de mês (ex: dia 31 + 1 mês)
  d.setMonth(d.getMonth() + monthsAhead);
  d.setDate(10);
  return d;
}

async function findCategoryId(name: string): Promise<string | null> {
  const cat = await (prisma as any).financialCategory.findFirst({
    where: { name, isActive: true },
  });
  return cat?.id ?? null;
}

/**
 * Gera `installments` mensalidades PENDENTES (uma por mês) para uma matrícula,
 * e, opcionalmente, uma cobrança de taxa de matrícula.
 * Retorna os ids das transações criadas (primeira = mais próxima do vencimento).
 */
export async function gerarMensalidades(opts: {
  studentId: string;
  enrollmentId: string;
  monthlyAmount: number;
  installments: number;
  courseName: string;
  enrollmentFee?: number | null;
  enrollmentFeeDueDate?: Date | string | null;
  startDate?: Date;
  /** cupom já validado a aplicar (isenção de taxa / desconto na mensalidade). */
  coupon?: CouponEffect | null;
}): Promise<string[]> {
  const { studentId, enrollmentId, monthlyAmount, courseName } = opts;
  const installments = Math.max(1, opts.installments || 1);
  const base = opts.startDate ? new Date(opts.startDate) : new Date();
  const coupon = opts.coupon ?? null;
  const ids: string[] = [];

  const mensalidadeCat = await findCategoryId('Mensalidade');

  // Taxa de matrícula (opcional) — isenta se o cupom cobrir. Vencimento: data
  // fixa configurada no Financeiro (Preços dos Cursos); senão, 7 dias após hoje.
  if (opts.enrollmentFee && opts.enrollmentFee > 0 && !coupon?.waiveEnrollmentFee) {
    const matriculaCat = (await findCategoryId('Matrícula')) ?? mensalidadeCat;
    let dueDate: Date;
    if (opts.enrollmentFeeDueDate) {
      dueDate = new Date(opts.enrollmentFeeDueDate);
    } else {
      dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 7);
    }
    const fee = await (prisma as any).financialTransaction.create({
      data: {
        type: 'RECEITA',
        status: 'PENDENTE',
        amount: opts.enrollmentFee,
        description: `Taxa de matrícula — ${courseName}`,
        dueDate,
        categoryId: matriculaCat,
        studentId,
        enrollmentId,
      },
    });
    ids.push(fee.id);
  }

  if (monthlyAmount > 0) {
    for (let i = 0; i < installments; i++) {
      const dueDate = mensalidadeDueDate(base, i + 1);
      const amount = discountedMonthly(coupon, monthlyAmount, i);
      const t = await (prisma as any).financialTransaction.create({
        data: {
          type: 'RECEITA',
          status: 'PENDENTE',
          amount,
          description: `Mensalidade ${i + 1}/${installments} — ${courseName}`,
          dueDate,
          categoryId: mensalidadeCat,
          studentId,
          enrollmentId,
          ...(coupon && amount < monthlyAmount ? { notes: `Cupom ${coupon.code}` } : {}),
        },
      });
      ids.push(t.id);
    }
  }

  return ids;
}

/**
 * Gera as presenças PENDENTES de um aluno para TODAS as aulas já existentes
 * da turma (CourseClass), via disciplinas vinculadas. Idempotente: usa
 * skipDuplicates, então pode ser chamado quantas vezes for preciso.
 *
 * Necessário porque o sistema só cria Attendance no momento em que a aula é
 * criada (lessonController). Sem isto, alunos matriculados DEPOIS das aulas
 * nunca aparecem na lista de presença.
 */
export async function sincronizarPresencas(studentId: string, classId: string): Promise<number> {
  const lessons = await prisma.lesson.findMany({
    where: { disciplines: { some: { courseClasses: { some: { id: classId } } } } },
    select: { id: true },
  });
  if (lessons.length === 0) return 0;

  const result = await (prisma as any).attendance.createMany({
    data: lessons.map((l) => ({ lessonId: l.id, studentId, status: 'PENDING' })),
    skipDuplicates: true,
  });
  return result.count ?? 0;
}

/** Acesso real ao banco usado por ensureStudentAndUserWith (student-identity.ts). */
// Campos lidos do aluno existente (perfil atual, para preencher só o que está vazio).
const studentSelect = {
  id: true,
  cpf: true,
  email: true,
  phone: true,
  birthDate: true,
  maritalStatus: true,
  address: true,
  conversionTime: true,
  churchMembershipTime: true,
  isBaptized: true,
  baptismTime: true,
  churchName: true,
  churchId: true,
  familyId: true,
  userId: true,
} as const;

const studentDb: StudentDb = {
  findStudentByEmail: (email) => prisma.student.findUnique({ where: { email }, select: studentSelect }) as Promise<StudentRow | null>,
  async findStudentByCpfDigits(digits) {
    // Cadastros antigos podem ter CPF com máscara e os novos sem (ou o contrário).
    const found = await prisma.student.findFirst({
      where: { cpf: { in: cpfStoredVariants(digits) } },
      select: studentSelect,
    });
    if (found) return found as StudentRow;
    // Qualquer outro formato (espaços, pontos soltos...): compara só os dígitos.
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Student"
      WHERE regexp_replace("cpf", '[^0-9]', '', 'g') = ${digits}
      LIMIT 1`;
    if (!rows[0]) return null;
    return (await prisma.student.findUnique({ where: { id: rows[0].id }, select: studentSelect })) as StudentRow | null;
  },
  async updateStudent(id, data) {
    await prisma.student.update({ where: { id }, data: data as any });
  },
  createStudent: (data) => prisma.student.create({ data: data as any, select: { id: true } }),
  findUserByEmail: (email) => prisma.user.findUnique({ where: { email }, select: { id: true } }),
  createUser: (data) =>
    prisma.user.create({ data: { ...data, role: 'ALUNO', active: true }, select: { id: true } }),
  async linkUser(studentId, userId) {
    await prisma.student.update({ where: { id: studentId }, data: { userId } });
  },
  hashPassword,
};

/**
 * Garante Student + User(ALUNO). Reaproveita o cadastro existente pelo e-mail ou,
 * se não houver, pelo CPF (ver student-identity.ts).
 */
export async function ensureStudentAndUser(person: StudentIdentityPerson): Promise<{ studentId: string; matchedBy: StudentMatch; loginEmailMasked: string | null; hasLogin: boolean }> {
  return ensureStudentAndUserWith(studentDb, person);
}

export interface PersonInput {
  name: string;
  email: string;
  phone?: string | null;
  cpf?: string | null;
  isMemberOfSede?: boolean; // declarado na matrícula genérica
  // Dados pessoais
  birthDate?: string | null; // ISO (yyyy-mm-dd)
  maritalStatus?: string | null;
  address?: string | null; // endereço completo já montado (a partir do CEP)
  // Vida cristã
  conversionTime?: string | null;
  churchName?: string | null; // igreja que frequenta
  churchMembershipTime?: string | null;
  isBaptized?: boolean | null;
  baptismTime?: string | null;
}

export interface MatricularGrupoInput {
  classId: string;
  origin: 'ADMIN' | 'PUBLIC_LINK';
  churchId?: string | null; // igreja vinculada (link parceira / seleção)
  people: PersonInput[];
  family?: { name: string; responsibleName?: string; responsiblePhone?: string } | null;
  /** ignora a validação de matrícula aberta (uso admin). */
  skipOpenCheck?: boolean;
  /** código de cupom (isenção de taxa / desconto), aplicado a cada pessoa do lote. */
  couponCode?: string | null;
}

export interface EnrollmentResult {
  enrollmentId: string;
  studentId: string;
  tier: PriceTier;
  monthlyAmount: number;
  /** valor da 1ª mensalidade após cupom (igual a monthlyAmount se sem desconto). */
  discountedMonthlyAmount: number;
  appliedCouponCode: string | null;
  transactionIds: string[];
  /** Como o cadastro do aluno foi achado: pelo e-mail, pelo CPF ou criado agora. */
  matchedBy: StudentMatch;
  /** E-mail do cadastro anterior MASCARADO (só quando achado pelo CPF). Nunca o e-mail completo. */
  loginEmailMasked: string | null;
  /** false quando o cadastro achado pelo CPF não tem usuário (sem login para indicar). */
  hasLogin: boolean;
}

export interface MatriculaResultado {
  enrollments: EnrollmentResult[];
}

/**
 * Matrícula em lote: cria família (se aplicável), alunos, matrículas com preço
 * resolvido e mensalidades. Usado pelo link público e pelo cadastro manual.
 */
export async function matricularGrupo(input: MatricularGrupoInput): Promise<MatriculaResultado> {
  const courseClass = await prisma.courseClass.findUnique({
    where: { id: input.classId },
    include: { course: { include: { coursePrice: true } } },
  });
  if (!courseClass) throw new Error('Turma não encontrada.');

  // Duas pessoas com o mesmo CPF no mesmo envio virariam um aluno só (a segunda sumiria).
  const duplicateCpf = duplicateCpfMessage(input.people);
  if (duplicateCpf) throw new Error(duplicateCpf);
  // O mesmo vale para e-mail repetido (também vira um aluno só).
  const duplicateEmail = duplicateEmailMessage(input.people);
  if (duplicateEmail) throw new Error(duplicateEmail);

  const cc = courseClass as any;
  if (!input.skipOpenCheck) {
    if (cc.enrollmentStatus !== 'ABERTA') throw new Error('As matrículas desta turma estão fechadas.');
    const now = new Date();
    if (cc.enrollmentOpensAt && now < new Date(cc.enrollmentOpensAt)) throw new Error('As matrículas ainda não abriram.');
    if (cc.enrollmentClosesAt && now > new Date(cc.enrollmentClosesAt)) throw new Error('O período de matrícula encerrou.');
  }

  const coursePrice = (cc.course?.coursePrice ?? null) as CoursePriceTiers | null;
  const courseName = cc.course?.name ?? 'Curso';
  const installments = cc.installments ?? 1;

  // Igreja vinculada.
  let church: any = null;
  if (input.churchId) {
    church = await (prisma as any).church.findUnique({ where: { id: input.churchId } });
  }
  const isPartnerChurch = !!church?.isPartner;
  const churchType = church?.type ?? null;

  // Família (se mais de uma pessoa ou family informada).
  let familyId: string | null = null;
  if (input.family && (input.people.length > 1 || input.family.responsibleName)) {
    const fam = await (prisma as any).family.create({
      data: {
        name: input.family.name,
        responsibleName: input.family.responsibleName || null,
        responsiblePhone: input.family.responsiblePhone || null,
      },
    });
    familyId = fam.id;
  }
  const familyCount = familyId ? input.people.length : 0;

  // Contagem do grupo parceiro = já matriculados nesta turma + este lote.
  let partnerGroupCount = input.people.length;
  if (isPartnerChurch && church) {
    const existing = await prisma.enrollment.count({
      where: { classId: input.classId, churchId: church.id } as any,
    });
    partnerGroupCount = existing + input.people.length;
  }

  const enrollments: MatriculaResultado['enrollments'] = [];

  for (const person of input.people) {
    // type efetivo da igreja para esta pessoa.
    const effectiveChurchType = churchType ?? (person.isMemberOfSede ? 'SEDE' : null);

    const { amount, tier } = resolveMonthlyPrice({
      coursePrice,
      churchType: effectiveChurchType,
      isPartnerChurch,
      familyCount,
      partnerGroupCount,
    });

    const { studentId, matchedBy, loginEmailMasked, hasLogin } = await ensureStudentAndUser({
      name: person.name,
      email: person.email,
      phone: person.phone,
      cpf: person.cpf,
      familyId,
      churchId: church?.id ?? null,
      // Igreja vinculada (link parceira) tem prioridade; senão usa a declarada pela pessoa.
      churchName: church?.name ?? person.churchName ?? null,
      birthDate: person.birthDate ? new Date(person.birthDate) : null,
      maritalStatus: person.maritalStatus ?? null,
      address: person.address ?? null,
      conversionTime: person.conversionTime ?? null,
      churchMembershipTime: person.churchMembershipTime ?? null,
      isBaptized: typeof person.isBaptized === 'boolean' ? person.isBaptized : null,
      baptismTime: person.baptismTime ?? null,
    });

    // Evita matrícula duplicada (constraint @@unique studentId+classId).
    const dup = await prisma.enrollment.findFirst({ where: { studentId, classId: input.classId } });
    if (dup) {
      await sincronizarPresencas(studentId, input.classId);
      enrollments.push({ enrollmentId: dup.id, studentId, tier, monthlyAmount: amount, discountedMonthlyAmount: amount, appliedCouponCode: null, transactionIds: [], matchedBy, loginEmailMasked, hasLogin });
      continue;
    }

    // Cupom: revalida por aluno (respeita "1 uso por aluno" e limite de usos).
    let couponEffect: CouponEffect | null = null;
    if (input.couponCode) {
      const v = await validateCoupon(input.couponCode, { classId: input.classId, studentId });
      if (v.ok) couponEffect = v.effect;
    }

    const enrollment = await prisma.enrollment.create({
      data: {
        studentId,
        classId: input.classId,
        status: 'CURSANDO',
        priceTier: tier,
        monthlyAmount: amount,
        churchId: church?.id ?? null,
        origin: input.origin,
      } as any,
    });

    await sincronizarPresencas(studentId, input.classId);

    const transactionIds = await gerarMensalidades({
      studentId,
      enrollmentId: enrollment.id,
      monthlyAmount: amount,
      installments,
      courseName,
      enrollmentFee: coursePrice?.enrollmentFee ?? null,
      enrollmentFeeDueDate: coursePrice?.enrollmentFeeDueDate ?? null,
      startDate: cc.startDate ?? undefined,
      coupon: couponEffect,
    });

    if (couponEffect) await redeemCoupon(couponEffect, { studentId, enrollmentId: enrollment.id });

    enrollments.push({
      enrollmentId: enrollment.id,
      studentId,
      tier,
      monthlyAmount: amount,
      discountedMonthlyAmount: discountedMonthly(couponEffect, amount, 0),
      appliedCouponCode: couponEffect?.code ?? null,
      transactionIds,
      matchedBy,
      loginEmailMasked,
      hasLogin,
    });
  }

  return { enrollments };
}

export interface AutoMatriculaResultado {
  enrollmentId: string;
  alreadyEnrolled: boolean;
  tier: PriceTier;
  monthlyAmount: number;
  discountedMonthlyAmount: number;
  appliedCouponCode: string | null;
  transactionIds: string[];
}

/**
 * Auto-matrícula de um aluno JÁ EXISTENTE (logado no portal) em uma turma com
 * matrículas abertas. Reaproveita o Student/User e resolve o preço a partir da
 * igreja já vinculada ao aluno. Idempotente: se já matriculado, apenas
 * sincroniza presenças e retorna a matrícula existente.
 */
export async function matricularAlunoExistente(studentId: string, classId: string, couponCode?: string | null): Promise<AutoMatriculaResultado> {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: { church: true } as any,
  });
  if (!student) throw new Error('Aluno não encontrado.');

  const courseClass = await prisma.courseClass.findUnique({
    where: { id: classId },
    include: { course: { include: { coursePrice: true } } },
  });
  if (!courseClass) throw new Error('Turma não encontrada.');

  const cc = courseClass as any;
  if (cc.enrollmentStatus !== 'ABERTA') throw new Error('As matrículas desta turma estão fechadas.');
  const now = new Date();
  if (cc.enrollmentOpensAt && now < new Date(cc.enrollmentOpensAt)) throw new Error('As matrículas ainda não abriram.');
  if (cc.enrollmentClosesAt && now > new Date(cc.enrollmentClosesAt)) throw new Error('O período de matrícula encerrou.');

  // Já matriculado nesta turma? (constraint @@unique studentId+classId)
  const dup = await prisma.enrollment.findFirst({ where: { studentId, classId } });
  if (dup) {
    await sincronizarPresencas(studentId, classId);
    return {
      enrollmentId: dup.id,
      alreadyEnrolled: true,
      tier: ((dup as any).priceTier as PriceTier) ?? 'NON_MEMBER',
      monthlyAmount: (dup as any).monthlyAmount ?? 0,
      discountedMonthlyAmount: (dup as any).monthlyAmount ?? 0,
      appliedCouponCode: null,
      transactionIds: [],
    };
  }

  const coursePrice = (cc.course?.coursePrice ?? null) as CoursePriceTiers | null;
  const courseName = cc.course?.name ?? 'Curso';
  const installments = cc.installments ?? 1;

  const church = (student as any).church;
  const isPartnerChurch = !!church?.isPartner;
  const churchType = church?.type ?? null;

  // Contagem do grupo parceiro = já matriculados nesta turma + este aluno.
  let partnerGroupCount = 1;
  if (isPartnerChurch && church) {
    const existing = await prisma.enrollment.count({ where: { classId, churchId: church.id } as any });
    partnerGroupCount = existing + 1;
  }

  const { amount, tier } = resolveMonthlyPrice({
    coursePrice,
    churchType,
    isPartnerChurch,
    familyCount: 0,
    partnerGroupCount,
  });

  // Cupom (opcional): valida para este aluno/turma.
  let couponEffect: CouponEffect | null = null;
  if (couponCode) {
    const v = await validateCoupon(couponCode, { classId, studentId });
    if (v.ok) couponEffect = v.effect;
  }

  const enrollment = await prisma.enrollment.create({
    data: {
      studentId,
      classId,
      status: 'CURSANDO',
      priceTier: tier,
      monthlyAmount: amount,
      churchId: church?.id ?? null,
      origin: 'PORTAL',
    } as any,
  });

  await sincronizarPresencas(studentId, classId);

  const transactionIds = await gerarMensalidades({
    studentId,
    enrollmentId: enrollment.id,
    monthlyAmount: amount,
    installments,
    courseName,
    enrollmentFee: coursePrice?.enrollmentFee ?? null,
    enrollmentFeeDueDate: coursePrice?.enrollmentFeeDueDate ?? null,
    startDate: cc.startDate ?? undefined,
    coupon: couponEffect,
  });

  if (couponEffect) await redeemCoupon(couponEffect, { studentId, enrollmentId: enrollment.id });

  return {
    enrollmentId: enrollment.id,
    alreadyEnrolled: false,
    tier,
    monthlyAmount: amount,
    discountedMonthlyAmount: discountedMonthly(couponEffect, amount, 0),
    appliedCouponCode: couponEffect?.code ?? null,
    transactionIds,
  };
}
