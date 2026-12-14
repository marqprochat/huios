// Identidade do aluno na matrícula: acha o cadastro existente por e-mail ou CPF
// e cria o aluno novo quando não existe. Sem import de Prisma: o acesso ao banco
// entra por parâmetro (StudentDb), assim dá para testar sem banco.
//
// Por que existe: Student.email e Student.cpf são @unique. Antes, só o e-mail era
// procurado; quem voltava com OUTRO e-mail e o mesmo CPF fazia o sistema tentar
// criar um segundo Student e estourar "Unique constraint failed (cpf)".

import { maskCpf, onlyDigits } from './masks.ts';

export interface StudentIdentityPerson {
  name: string;
  email: string;
  phone?: string | null;
  cpf?: string | null;
  familyId?: string | null;
  churchId?: string | null;
  churchName?: string | null;
  birthDate?: Date | null;
  maritalStatus?: string | null;
  address?: string | null;
  conversionTime?: string | null;
  churchMembershipTime?: string | null;
  isBaptized?: boolean | null;
  baptismTime?: string | null;
}

export interface StudentRow {
  id: string;
  cpf?: string | null;
}

/** Acesso ao banco que a lógica precisa (a produção usa o Prisma). */
export interface StudentDb {
  findStudentByEmail(email: string): Promise<StudentRow | null>;
  /** Procura por CPF ignorando máscara. `digits` tem só os 11 dígitos. */
  findStudentByCpfDigits(digits: string): Promise<StudentRow | null>;
  updateStudent(id: string, data: Record<string, unknown>): Promise<void>;
  createStudent(data: Record<string, unknown>): Promise<{ id: string }>;
  findUserByEmail(email: string): Promise<{ id: string } | null>;
  createUser(data: { name: string; email: string; password: string }): Promise<{ id: string }>;
  linkUser(studentId: string, userId: string): Promise<void>;
  hashPassword(raw: string): Promise<string>;
}

export type StudentMatch = 'email' | 'cpf' | 'new';

/** Só os dígitos do CPF; null quando não tem os 11 dígitos (valor inútil para comparar). */
export function cpfDigits(cpf: string | null | undefined): string | null {
  const d = onlyDigits(cpf ?? '');
  return d.length === 11 ? d : null;
}

/** Formatos em que o CPF pode estar gravado: como veio, só dígitos e com máscara. */
export function cpfStoredVariants(cpf: string | null | undefined): string[] {
  const raw = (cpf ?? '').trim();
  const digits = cpfDigits(raw);
  if (!digits) return raw ? [raw] : [];
  return [...new Set([raw, digits, maskCpf(digits)])];
}

/**
 * Garante o Student (e o login do aluno, se for novo).
 *  1. Acha por e-mail; se não achar e houver CPF, acha pelo CPF (com ou sem máscara).
 *  2. Achou por CPF com e-mail diferente: reaproveita o cadastro e NÃO troca o
 *     e-mail dele (é o login e é @unique em User).
 *  3. Achou por e-mail mas o CPF enviado é de OUTRO aluno: não grava o CPF (evita
 *     violar o @unique) e segue com os demais dados.
 */
export async function ensureStudentAndUserWith(
  db: StudentDb,
  person: StudentIdentityPerson
): Promise<{ studentId: string; matchedBy: StudentMatch }> {
  const email = person.email.trim().toLowerCase();
  const digits = cpfDigits(person.cpf);

  let existing = await db.findStudentByEmail(email);
  let matchedBy: StudentMatch = 'email';
  if (!existing && digits) {
    existing = await db.findStudentByCpfDigits(digits);
    matchedBy = 'cpf';
  }

  // Campos pessoais/espirituais (só inclui o que veio preenchido).
  const profileData: Record<string, unknown> = {
    ...(person.phone ? { phone: person.phone } : {}),
    ...(person.cpf ? { cpf: person.cpf } : {}),
    ...(person.birthDate ? { birthDate: person.birthDate } : {}),
    ...(person.maritalStatus ? { maritalStatus: person.maritalStatus } : {}),
    ...(person.address ? { address: person.address } : {}),
    ...(person.conversionTime ? { conversionTime: person.conversionTime } : {}),
    ...(person.churchMembershipTime ? { churchMembershipTime: person.churchMembershipTime } : {}),
    ...(typeof person.isBaptized === 'boolean' ? { isBaptized: person.isBaptized } : {}),
    ...(person.baptismTime ? { baptismTime: person.baptismTime } : {}),
  };

  if (existing) {
    if (matchedBy === 'cpf') {
      // Achado justamente pelo CPF: já tem esse CPF, não precisa regravar.
      delete profileData.cpf;
    } else if (digits) {
      // Achado pelo e-mail: só grava o CPF se não for de outro aluno.
      const owner = await db.findStudentByCpfDigits(digits);
      if (owner && owner.id !== existing.id) {
        delete profileData.cpf;
      } else if (cpfDigits(existing.cpf) === digits) {
        delete profileData.cpf; // mesmo CPF, só muda a máscara: não mexe
      }
    }

    await db.updateStudent(existing.id, {
      ...profileData,
      ...(person.familyId ? { familyId: person.familyId } : {}),
      ...(person.churchId ? { churchId: person.churchId } : {}),
      ...(person.churchName ? { churchName: person.churchName } : {}),
    });
    return { studentId: existing.id, matchedBy };
  }

  const student = await db.createStudent({
    name: person.name,
    email,
    phone: person.phone || null,
    cpf: person.cpf || null,
    churchName: person.churchName || null,
    familyId: person.familyId || null,
    churchId: person.churchId || null,
    ...profileData,
  });

  // Cria login (senha = CPF só números, ou 'huios123').
  try {
    const rawPassword = person.cpf ? person.cpf.replace(/\D/g, '') || 'huios123' : 'huios123';
    const hashedPw = await db.hashPassword(rawPassword);
    const existingUser = await db.findUserByEmail(email);
    const userId = existingUser
      ? existingUser.id
      : (await db.createUser({ name: person.name, email, password: hashedPw })).id;
    await db.linkUser(student.id, userId);
  } catch (e: unknown) {
    console.warn('Não foi possível criar login do aluno:', e instanceof Error ? e.message : e);
  }

  return { studentId: student.id, matchedBy: 'new' };
}

/** Pedaços do erro do Prisma que importam; evita depender do tipo do Prisma. */
interface PrismaLikeError {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  meta?: { target?: unknown } | null;
}

/**
 * Mensagem em português para erros do banco que não podem chegar crus à tela.
 * Devolve null quando não é erro do Prisma (aí vale a mensagem normal do erro).
 */
export function friendlyDbErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as PrismaLikeError;

  if (e.code === 'P2002') {
    const rawTarget = e.meta?.target;
    const target = Array.isArray(rawTarget) ? rawTarget.join(',') : String(rawTarget ?? '');
    if (/cpf/i.test(target)) {
      return 'Já existe um cadastro com este CPF (talvez com outro e-mail). Confira o CPF ou procure a secretaria.';
    }
    if (/email/i.test(target)) {
      return 'Este e-mail já está em uso em outro cadastro. Use outro e-mail ou procure a secretaria.';
    }
    return 'Já existe um cadastro com estes dados. Confira as informações ou procure a secretaria.';
  }

  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (name.startsWith('PrismaClient') || /Invalid `prisma\./.test(message)) {
    return 'Não foi possível concluir agora. Tente novamente em instantes ou procure a secretaria.';
  }
  return null;
}
