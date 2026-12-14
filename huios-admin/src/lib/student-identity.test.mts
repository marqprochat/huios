import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cpfDigits,
  cpfStoredVariants,
  duplicateCpfMessage,
  duplicateEmailMessage,
  ensureStudentAndUserWith,
  friendlyDbErrorMessage,
  maskEmail,
  onlyEmptyFields,
  type StudentDb,
} from './student-identity.ts';

interface FakeStudent {
  id: string;
  email: string;
  cpf: string | null;
  phone?: string | null;
  address?: string | null;
  userId?: string | null;
  [k: string]: unknown;
}

/** Banco em memória com as mesmas regras @unique do schema (Student.email/cpf, User.email). */
function createFakeDb(initial: FakeStudent[] = [], users: { id: string; email: string }[] = []) {
  const students = [...initial];
  const userRows = [...users];
  const digits = (v?: string | null) => (v ?? '').replace(/\D/g, '');
  const uniqueError = (field: string) =>
    Object.assign(new Error(`Unique constraint failed on the fields: (\`${field}\`)`), {
      code: 'P2002',
      meta: { target: [field] },
    });
  let seq = 0;

  const db: StudentDb = {
    findStudentByEmail: async (email) => students.find((s) => s.email === email) ?? null,
    // Só acha CPF igual dígito a dígito, como a produção faz.
    findStudentByCpfDigits: async (d) => students.find((s) => digits(s.cpf) === d) ?? null,
    updateStudent: async (id, data) => {
      const s = students.find((x) => x.id === id)!;
      if (data.cpf && students.some((o) => o.id !== id && o.cpf === data.cpf)) throw uniqueError('cpf');
      Object.assign(s, data);
    },
    createStudent: async (data) => {
      if (students.some((s) => s.email === data.email)) throw uniqueError('email');
      if (data.cpf && students.some((s) => s.cpf === data.cpf)) throw uniqueError('cpf');
      const s = { id: `s${++seq}`, ...data } as FakeStudent;
      students.push(s);
      return { id: s.id };
    },
    findUserByEmail: async (email) => userRows.find((u) => u.email === email) ?? null,
    createUser: async (data) => {
      const u = { id: `u${++seq}`, email: data.email };
      userRows.push(u);
      return u;
    },
    linkUser: async (studentId, userId) => {
      students.find((s) => s.id === studentId)!.userId = userId;
    },
    hashPassword: async (raw) => `hash:${raw}`,
  };
  return { db, students, userRows };
}

const person = (over: Record<string, unknown> = {}) => ({
  name: 'Maria da Silva',
  email: 'maria@novo.com',
  cpf: '123.456.789-09',
  phone: '(11) 99999-0000',
  ...over,
});

test('aluno novo continua sendo criado, com login (senha = CPF só números)', async () => {
  const { db, students, userRows } = createFakeDb();
  const r = await ensureStudentAndUserWith(db, person());
  assert.equal(r.matchedBy, 'new');
  assert.equal(students.length, 1);
  assert.equal(students[0].email, 'maria@novo.com');
  assert.equal(students[0].cpf, '123.456.789-09');
  assert.equal(userRows.length, 1);
  assert.equal(students[0].userId, userRows[0].id);
});

test('aluno novo sem CPF também funciona', async () => {
  const { db, students } = createFakeDb();
  const r = await ensureStudentAndUserWith(db, person({ cpf: null }));
  assert.equal(r.matchedBy, 'new');
  assert.equal(students[0].cpf, null);
});

test('mesmo e-mail reaproveita o aluno e atualiza o perfil', async () => {
  const { db, students } = createFakeDb([
    { id: 'a1', email: 'maria@novo.com', cpf: '123.456.789-09', phone: '(11) 1111-1111' },
  ]);
  const r = await ensureStudentAndUserWith(db, person({ phone: '(11) 98888-7777' }));
  assert.deepEqual(r, { studentId: 'a1', matchedBy: 'email', loginEmailMasked: null, hasLogin: true });
  assert.equal(students.length, 1);
  assert.equal(students[0].phone, '(11) 98888-7777');
});

test('REGRESSÃO: mesmo CPF com e-mail diferente reaproveita o aluno antigo, sem trocar o e-mail', async () => {
  const { db, students, userRows } = createFakeDb(
    [{ id: 'a1', email: 'maria@antigo.com', cpf: '123.456.789-09', phone: '(11) 1111-1111', userId: 'u0' }],
    [{ id: 'u0', email: 'maria@antigo.com' }]
  );
  const r = await ensureStudentAndUserWith(db, person({ email: 'Maria@Novo.com', address: 'Rua Nova, 10' }));
  assert.deepEqual(r, { studentId: 'a1', matchedBy: 'cpf', loginEmailMasked: 'm***@a***.com', hasLogin: true });
  assert.equal(students.length, 1, 'não cria outro Student');
  assert.equal(userRows.length, 1, 'não cria outro login');
  assert.equal(students[0].email, 'maria@antigo.com', 'e-mail (login) do cadastro antigo preservado');
  assert.equal(students[0].phone, '(11) 1111-1111', 'telefone já preenchido NÃO é sobrescrito');
  assert.equal(students[0].address, 'Rua Nova, 10', 'campo vazio é preenchido');
  assert.equal(students[0].cpf, '123.456.789-09');
});

test('CPF com máscara no cadastro antigo e sem máscara na matrícula nova', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', email: 'maria@antigo.com', cpf: '123.456.789-09' }]);
  const r = await ensureStudentAndUserWith(db, person({ cpf: '12345678909' }));
  assert.equal(r.matchedBy, 'cpf');
  assert.equal(students.length, 1);
  assert.equal(students[0].cpf, '123.456.789-09', 'formato antigo não é reescrito');
});

test('CPF sem máscara no cadastro antigo e com máscara na matrícula nova', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', email: 'maria@antigo.com', cpf: '12345678909' }]);
  const r = await ensureStudentAndUserWith(db, person({ cpf: '123.456.789-09' }));
  assert.equal(r.matchedBy, 'cpf');
  assert.equal(r.studentId, 'a1');
  assert.equal(students.length, 1);
});

test('mesmo e-mail e CPF só com máscara diferente: não reescreve o CPF', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', email: 'maria@novo.com', cpf: '12345678909' }]);
  const r = await ensureStudentAndUserWith(db, person({ cpf: '123.456.789-09' }));
  assert.equal(r.matchedBy, 'email');
  assert.equal(students[0].cpf, '12345678909');
});

test('e-mail de um aluno e CPF de OUTRO: não grava o CPF conflitante e não quebra', async () => {
  const { db, students } = createFakeDb([
    { id: 'a1', email: 'maria@novo.com', cpf: null },
    { id: 'a2', email: 'outra@x.com', cpf: '123.456.789-09' },
  ]);
  const r = await ensureStudentAndUserWith(db, person({ phone: '(11) 97777-6666' }));
  assert.deepEqual(r, { studentId: 'a1', matchedBy: 'email', loginEmailMasked: null, hasLogin: true });
  assert.equal(students[0].cpf, null, 'CPF de outro aluno não é gravado');
  assert.equal(students[0].phone, '(11) 97777-6666', 'demais dados seguem atualizando');
  assert.equal(students[1].cpf, '123.456.789-09');
});

test('e-mail existente sem CPF recebe o CPF quando ele está livre', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', email: 'maria@novo.com', cpf: null }]);
  await ensureStudentAndUserWith(db, person());
  assert.equal(students[0].cpf, '123.456.789-09');
});

test('CPF incompleto não é usado para procurar cadastro', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', email: 'maria@antigo.com', cpf: '123.456.789-09' }]);
  const r = await ensureStudentAndUserWith(db, person({ cpf: '123' }));
  assert.equal(r.matchedBy, 'new');
  assert.equal(students.length, 2);
});

test('cpfDigits e cpfStoredVariants', () => {
  assert.equal(cpfDigits('123.456.789-09'), '12345678909');
  assert.equal(cpfDigits('123'), null);
  assert.equal(cpfDigits(null), null);
  assert.deepEqual(cpfStoredVariants('12345678909').sort(), ['123.456.789-09', '12345678909']);
  assert.deepEqual(cpfStoredVariants('123.456.789-09').sort(), ['123.456.789-09', '12345678909']);
  assert.deepEqual(cpfStoredVariants(''), []);
});

test('friendlyDbErrorMessage: P2002 vira mensagem em português, sem texto cru do Prisma', () => {
  const cpf = friendlyDbErrorMessage({ code: 'P2002', meta: { target: ['cpf'] } });
  assert.match(cpf!, /CPF/);
  const email = friendlyDbErrorMessage({ code: 'P2002', meta: { target: 'Student_email_key' } });
  assert.match(email!, /e-mail/);
  const other = friendlyDbErrorMessage({ code: 'P2002', meta: null });
  assert.ok(other);
  for (const m of [cpf, email, other]) {
    assert.doesNotMatch(m!, /prisma|Unique constraint|invocation/i);
  }
});

test('friendlyDbErrorMessage: erro de validação do Prisma não vaza; erro comum passa direto', () => {
  const prismaErr = Object.assign(new Error('Invalid `prisma.student.create()` invocation: ...'), {
    name: 'PrismaClientValidationError',
  });
  const msg = friendlyDbErrorMessage(prismaErr);
  assert.ok(msg);
  assert.doesNotMatch(msg!, /prisma/i);
  assert.equal(friendlyDbErrorMessage(new Error('As matrículas desta turma estão fechadas.')), null);
  assert.equal(friendlyDbErrorMessage(undefined), null);
});

// ---- Risco A: achado só pelo CPF não sobrescreve nada do cadastro existente ----

test('RISCO A: achado só pelo CPF, nenhum campo já preenchido é sobrescrito (nome incluso)', async () => {
  const birth = new Date('1990-01-01');
  const { db, students } = createFakeDb([
    {
      id: 'a1',
      name: 'Maria Verdadeira',
      email: 'maria@antigo.com',
      cpf: '123.456.789-09',
      phone: '(11) 1111-1111',
      address: 'Rua Antiga, 1',
      birthDate: birth,
      maritalStatus: 'CASADO',
      churchName: 'Igreja Antiga',
      conversionTime: '5 anos',
      churchMembershipTime: '4 anos',
      isBaptized: true,
      baptismTime: '3 anos',
    },
  ]);
  await ensureStudentAndUserWith(
    db,
    person({
      name: 'Invasor Qualquer',
      phone: '(99) 90000-0000',
      address: 'Rua do Invasor, 9',
      birthDate: new Date('2000-02-02'),
      maritalStatus: 'SOLTEIRO',
      churchName: 'Outra Igreja',
      conversionTime: '1 mês',
      churchMembershipTime: '1 mês',
      isBaptized: false,
      baptismTime: '1 mês',
    })
  );
  const s = students[0];
  assert.equal(s.name, 'Maria Verdadeira');
  assert.equal(s.phone, '(11) 1111-1111');
  assert.equal(s.address, 'Rua Antiga, 1');
  assert.equal(s.birthDate, birth);
  assert.equal(s.maritalStatus, 'CASADO');
  assert.equal(s.churchName, 'Igreja Antiga');
  assert.equal(s.conversionTime, '5 anos');
  assert.equal(s.churchMembershipTime, '4 anos');
  assert.equal(s.isBaptized, true);
  assert.equal(s.baptismTime, '3 anos');
});

test('RISCO A: achado só pelo CPF, campos de perfil vazios são preenchidos', async () => {
  const { db, students } = createFakeDb([
    { id: 'a1', name: 'Maria', email: 'maria@antigo.com', cpf: '123.456.789-09', phone: null, address: '  ' },
  ]);
  await ensureStudentAndUserWith(db, person({ phone: '(11) 98888-7777', address: 'Rua Nova, 10', maritalStatus: 'CASADO' }));
  const s = students[0];
  assert.equal(s.phone, '(11) 98888-7777');
  assert.equal(s.address, 'Rua Nova, 10');
  assert.equal(s.maritalStatus, 'CASADO');
  assert.equal(s.email, 'maria@antigo.com');
});

test('RISCO A2: achado só pelo CPF, NUNCA grava família, igreja nem batismo, mesmo vazios', async () => {
  const { db, students } = createFakeDb([
    { id: 'a1', name: 'Maria', email: 'maria@antigo.com', cpf: '123.456.789-09', familyId: null, churchId: null, churchName: null, isBaptized: false, baptismTime: null },
  ]);
  const r = await ensureStudentAndUserWith(
    db,
    person({ familyId: 'f-estranho', churchId: 'c1', churchName: 'Conviva', isBaptized: true, baptismTime: '2 anos' })
  );
  assert.equal(r.matchedBy, 'cpf');
  const s = students[0];
  assert.equal(s.familyId, null);
  assert.equal(s.churchId, null);
  assert.equal(s.churchName, null);
  assert.equal(s.isBaptized, false);
  assert.equal(s.baptismTime, null);
});

test('RISCO A2: o caminho por e-mail continua gravando família, igreja e batismo como antes', async () => {
  const { db, students } = createFakeDb([{ id: 'a1', name: 'Maria', email: 'maria@novo.com', cpf: '123.456.789-09' }]);
  await ensureStudentAndUserWith(db, person({ familyId: 'f1', churchId: 'c1', churchName: 'Conviva', isBaptized: true }));
  assert.equal(students[0].familyId, 'f1');
  assert.equal(students[0].churchId, 'c1');
  assert.equal(students[0].churchName, 'Conviva');
  assert.equal(students[0].isBaptized, true);
});

test('RISCO A: o caminho por e-mail continua atualizando o perfil como antes', async () => {
  const { db, students } = createFakeDb([
    { id: 'a1', email: 'maria@novo.com', cpf: '123.456.789-09', phone: '(11) 1111-1111' },
  ]);
  await ensureStudentAndUserWith(db, person({ phone: '(11) 98888-7777' }));
  assert.equal(students[0].phone, '(11) 98888-7777');
});

test('onlyEmptyFields: só deixa passar o que está vazio no cadastro', () => {
  const out = onlyEmptyFields(
    { id: 'a1', phone: '(11) 1', address: null, churchName: '', isBaptized: false, baptismTime: 'x' },
    { phone: 'novo', address: 'rua', churchName: 'igreja', isBaptized: true, baptismTime: 'y', maritalStatus: 'CASADO' }
  );
  assert.deepEqual(out, { address: 'rua', churchName: 'igreja', isBaptized: true, maritalStatus: 'CASADO' });
});

// ---- Risco B: indicação de login mascarada ----

test('RISCO B: achado pelo CPF devolve o e-mail do login mascarado, nunca o completo', async () => {
  const { db } = createFakeDb(
    [{ id: 'a1', email: 'maria.silva@gmail.com', cpf: '123.456.789-09', userId: 'u0' }],
    [{ id: 'u0', email: 'maria.silva@gmail.com' }]
  );
  const r = await ensureStudentAndUserWith(db, person());
  assert.equal(r.matchedBy, 'cpf');
  assert.equal(r.loginEmailMasked, 'm***@g***.com');
  assert.ok(!JSON.stringify(r).includes('maria.silva'), 'o e-mail completo não aparece no resultado');
});

test('RISCO B: aluno novo e aluno achado pelo e-mail não trazem e-mail mascarado', async () => {
  const novo = await ensureStudentAndUserWith(createFakeDb().db, person());
  assert.equal(novo.loginEmailMasked, null);
  const porEmail = await ensureStudentAndUserWith(
    createFakeDb([{ id: 'a1', email: 'maria@novo.com', cpf: null }]).db,
    person()
  );
  assert.equal(porEmail.loginEmailMasked, null);
});

test('maskEmail', () => {
  assert.equal(maskEmail('maria@gmail.com'), 'm***@g***.com');
  assert.equal(maskEmail('joao@empresa.com.br'), 'j***@e***.com.br');
  assert.equal(maskEmail('a@b'), 'a***@b***');
  assert.equal(maskEmail('sem-arroba'), null);
  assert.equal(maskEmail(''), null);
  assert.equal(maskEmail(null), null);
});

// ---- Família: CPF repetido no mesmo formulário ----

test('FAMÍLIA: CPF repetido entre duas pessoas do formulário vira erro claro (com ou sem máscara)', () => {
  const msg = duplicateCpfMessage([{ cpf: '123.456.789-09' }, { cpf: '12345678909' }]);
  assert.ok(msg);
  assert.match(msg!, /CPF repetido/);
});

test('FAMÍLIA: CPFs diferentes, vazios ou incompletos não disparam o erro', () => {
  assert.equal(duplicateCpfMessage([{ cpf: '123.456.789-09' }, { cpf: '111.444.777-35' }]), null);
  assert.equal(duplicateCpfMessage([{ cpf: '' }, { cpf: null }, {}]), null);
  assert.equal(duplicateCpfMessage([{ cpf: '123' }, { cpf: '123' }]), null);
});

// ---- E-mail repetido no mesmo formulário ----

test('E-MAIL REPETIDO: duas pessoas com o mesmo e-mail (espaços e maiúsculas ignorados) viram erro claro', () => {
  const msg = duplicateEmailMessage([{ email: 'pai@x.com' }, { email: '  Pai@X.com ' }]);
  assert.ok(msg);
  assert.match(msg!, /E-mail repetido/);
});

test('E-MAIL REPETIDO: e-mails diferentes ou vazios não disparam o erro', () => {
  assert.equal(duplicateEmailMessage([{ email: 'pai@x.com' }, { email: 'filho@x.com' }]), null);
  assert.equal(duplicateEmailMessage([{ email: '' }, { email: null }, {}]), null);
});

// ---- Aluno antigo sem login ----

test('SEM LOGIN: achado pelo CPF e sem usuário, não indica e-mail de login (hasLogin=false)', async () => {
  const { db, students, userRows } = createFakeDb([{ id: 'a1', email: 'maria@antigo.com', cpf: '123.456.789-09' }]);
  const r = await ensureStudentAndUserWith(db, person());
  assert.equal(r.matchedBy, 'cpf');
  assert.equal(r.hasLogin, false);
  assert.equal(r.loginEmailMasked, null);
  assert.equal(userRows.length, 0, 'não cria login para cadastro existente');
  assert.equal(students[0].userId, undefined);
});

test('SEM LOGIN: usuário existente com o e-mail do cadastro (sem vínculo) também conta como login', async () => {
  const { db } = createFakeDb([{ id: 'a1', email: 'maria@antigo.com', cpf: '123.456.789-09' }], [{ id: 'u9', email: 'maria@antigo.com' }]);
  const r = await ensureStudentAndUserWith(db, person());
  assert.equal(r.hasLogin, true);
  assert.equal(r.loginEmailMasked, 'm***@a***.com');
});
