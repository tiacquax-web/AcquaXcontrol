/**
 * Diagnóstico (e correção opcional) de filipetas de Água Quente enviadas a
 * unidades que não têm medidor de Água Quente.
 *
 * Caso de origem: Livre-Wish Panambi, migrado de Gás para Água Quente em
 * 07/12/2026. Uma moradora de um bloco sem água quente recebeu filipeta de
 * água quente, inclusive em 08/12, sem ninguém ter mexido na unidade.
 *
 * O que mostra (só leitura):
 *   1. Por bloco: unidades, medidores ativos por tipo, unidades com conta de
 *      Água Quente/Gás e quantas dessas NÃO têm medidor do tipo.
 *   2. Contas da concessionária do condomínio por tipo e mês.
 *   3. Filipetas dos últimos N dias por dia, status, tipo e bloco, marcando as
 *      que eram REENVIO (job criado antes e enviado de novo depois).
 *   4. Lista das filipetas de Água Quente/Gás enviadas a unidades sem o
 *      medidor (as pessoas afetadas), com quem disparou.
 *
 * Correção (só com --apply):
 *   - Cancela filipetas pendentes de Água Quente/Gás para unidades sem o
 *     medidor (o código novo já faz isso no envio; aqui limpa a fila).
 *   - Com --bloco "B" --voltar-para gas: devolve para Gás os medidores e as
 *     contas por unidade de Água Quente DESSE bloco (use só se o bloco tem gás
 *     de verdade e foi migrado junto por engano). Valores de consumo e R$ são
 *     preservados.
 *
 * Uso:
 *   DATABASE_URL="mongodb+srv://..." node scripts/diagnostico-agua-quente.js
 *   DATABASE_URL=... node scripts/diagnostico-agua-quente.js --condominio "Panambi" --dias 20
 *   DATABASE_URL=... node scripts/diagnostico-agua-quente.js --bloco "B" --voltar-para gas          (simulação)
 *   DATABASE_URL=... node scripts/diagnostico-agua-quente.js --bloco "B" --voltar-para gas --apply  (grava)
 */

const { MongoClient } = require('mongodb');

const DATABASE_URL = process.env.DATABASE_URL;
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const APPLY = args.includes('--apply');
const COMPLEX_QUERY = arg('condominio', 'Panambi');
const DAYS = Number(arg('dias', '15'));
const BLOCK = arg('bloco', null);
const REVERT_TO = arg('voltar-para', null);

const NOT_DELETED = { $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] };

const normalize = (v) =>
  (v ?? '').toString().trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Mesma regra de lib/utility-types.ts (utilityFromText).
function utilityFromText(value) {
  const v = normalize(value);
  if (!v) return null;
  if (['water', 'hot_water', 'gas', 'energy'].includes(v)) return v;
  if (v === 'aq' || v.includes('quente') || v.includes('hot water') || v.includes('hot_water')) return 'hot_water';
  if (v === 'g' || v === 'gs' || v.includes('gas')) return 'gas';
  if (['e', 'en', 'ee'].includes(v) || v.includes('energia') || v.includes('energy') || v.includes('eletric') || v.includes('electric')) return 'energy';
  if (['a', 'ag', 'af', 'h2o', 'w'].includes(v) || v.includes('agua') || v.includes('water') || v.includes('fria') || v.includes('sabesp') || v.includes('saneamento')) return 'water';
  return null;
}
const LABEL = { water: 'Água Fria', hot_water: 'Água Quente', gas: 'Gás', energy: 'Energia', null: 'sem tipo' };
const GUARDED = ['hot_water', 'gas'];

const daySP = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-');
const timeSP = (d) => (d ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-');

async function main() {
  if (!DATABASE_URL) {
    console.error('Defina DATABASE_URL.');
    process.exit(1);
  }
  if ((BLOCK && !REVERT_TO) || (!BLOCK && REVERT_TO)) {
    console.error('Use --bloco e --voltar-para juntos (ex.: --bloco "B" --voltar-para gas).');
    process.exit(1);
  }
  if (REVERT_TO && !['gas', 'water'].includes(REVERT_TO)) {
    console.error('--voltar-para aceita: gas ou water.');
    process.exit(1);
  }

  const client = new MongoClient(DATABASE_URL);
  await client.connect();
  const db = client.db();
  const C = (n) => db.collection(n);

  console.log(APPLY ? '*** MODO APLICAR: vai gravar no banco ***\n' : '(simulação: nada é gravado; use --apply para gravar)\n');

  const regex = new RegExp(COMPLEX_QUERY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const complexes = await C('Complexes').find({ socialName: regex, ...NOT_DELETED }).project({ _id: 1, socialName: 1 }).toArray();
  if (complexes.length === 0) {
    console.log(`Nenhum condomínio com "${COMPLEX_QUERY}" no nome.`);
    await client.close();
    return;
  }

  const typeMeters = await C('TypeMeters').find({}).project({ _id: 1, name: 1, acronym: 1, deletedAt: 1 }).toArray();
  const utilOfType = new Map(typeMeters.map((t) => [String(t._id), utilityFromText(t.name) ?? utilityFromText(t.acronym)]));

  for (const complex of complexes) {
    console.log('='.repeat(80));
    console.log(`CONDOMÍNIO: ${complex.socialName} (${complex._id})`);
    console.log('='.repeat(80));

    const blocks = await C('Blocks').find({ complexId: complex._id, ...NOT_DELETED }).project({ _id: 1, name: 1 }).toArray();
    const blockName = new Map(blocks.map((b) => [String(b._id), b.name]));
    const apartments = await C('Apartments')
      .find({ $and: [{ $or: [{ complexId: complex._id }, { blockId: { $in: blocks.map((b) => b._id) } }] }, NOT_DELETED] })
      .project({ _id: 1, name: 1, blockId: 1 })
      .toArray();
    const aptById = new Map(apartments.map((a) => [String(a._id), a]));
    const aptIds = apartments.map((a) => a._id);
    const aptLabel = (id) => {
      const a = aptById.get(String(id));
      return a ? `${blockName.get(String(a.blockId)) ?? '-'} / ${a.name}` : `(unidade ${id})`;
    };

    const meters = await C('Meters').find({ apartmentId: { $in: aptIds }, ...NOT_DELETED }).project({ _id: 1, apartmentId: 1, typeMeterId: 1, register: 1, updatedAt: 1 }).toArray();
    const utilsByApt = new Map();
    for (const m of meters) {
      const u = m.typeMeterId ? (utilOfType.get(String(m.typeMeterId)) ?? null) : 'water';
      if (!utilsByApt.has(String(m.apartmentId))) utilsByApt.set(String(m.apartmentId), new Set());
      if (u) utilsByApt.get(String(m.apartmentId)).add(u);
    }
    const hasMeter = (aptId, u) => !!utilsByApt.get(String(aptId))?.has(u);

    const reports = await C('ApartmentConsumptionReports')
      .find({ apartmentId: { $in: aptIds }, utilityType: { $in: GUARDED }, ...NOT_DELETED })
      .project({ _id: 1, apartmentId: 1, utilityType: 1, monthRef: 1, yearRef: 1, dealershipReadingId: 1, consumption: 1, totalUnit: 1, updatedAt: 1 })
      .toArray();
    const reportById = new Map(reports.map((r) => [String(r._id), r]));

    // 1) Por bloco
    console.log('\n1) POR BLOCO (medidores ativos e contas de Água Quente/Gás)');
    const byBlock = new Map();
    for (const a of apartments) {
      const b = blockName.get(String(a.blockId)) ?? '(sem bloco)';
      if (!byBlock.has(b)) byBlock.set(b, { units: 0, meters: {}, reports: {}, orphanUnits: { hot_water: new Set(), gas: new Set() } });
      byBlock.get(b).units++;
    }
    for (const m of meters) {
      const a = aptById.get(String(m.apartmentId));
      const b = blockName.get(String(a?.blockId)) ?? '(sem bloco)';
      const u = LABEL[m.typeMeterId ? (utilOfType.get(String(m.typeMeterId)) ?? 'null') : 'water'];
      const row = byBlock.get(b);
      if (row) row.meters[u] = (row.meters[u] || 0) + 1;
    }
    for (const r of reports) {
      const a = aptById.get(String(r.apartmentId));
      const b = blockName.get(String(a?.blockId)) ?? '(sem bloco)';
      const row = byBlock.get(b);
      if (!row) continue;
      row.reports[LABEL[r.utilityType]] = (row.reports[LABEL[r.utilityType]] || 0) + 1;
      if (!hasMeter(r.apartmentId, r.utilityType)) row.orphanUnits[r.utilityType].add(String(r.apartmentId));
    }
    for (const [b, row] of [...byBlock.entries()].sort()) {
      console.log(`  Bloco ${b}: ${row.units} unidades`);
      console.log(`    medidores: ${Object.entries(row.meters).map(([k, v]) => `${k}=${v}`).join(', ') || 'nenhum'}`);
      console.log(`    contas por unidade: ${Object.entries(row.reports).map(([k, v]) => `${k}=${v}`).join(', ') || 'nenhuma de AQ/Gás'}`);
      for (const u of GUARDED) {
        if (row.orphanUnits[u].size) console.log(`    !! ${row.orphanUnits[u].size} unidade(s) com conta de ${LABEL[u]} SEM medidor de ${LABEL[u]}`);
      }
    }

    // 2) Contas da concessionária
    console.log('\n2) CONTAS DA CONCESSIONÁRIA DO CONDOMÍNIO');
    const drs = await C('DealershipReadings').find({ complexId: complex._id, ...NOT_DELETED }).project({ _id: 1, type: 1, monthRef: 1, yearRef: 1, updatedAt: 1 }).sort({ yearRef: -1, monthRef: -1 }).limit(24).toArray();
    for (const d of drs) console.log(`  ${d.monthRef}/${d.yearRef}  ${LABEL[d.type] ?? d.type}  (id ${d._id}, alterada ${timeSP(d.updatedAt)})`);

    // 3) Filipetas dos últimos N dias
    const since = new Date(Date.now() - DAYS * 24 * 3600 * 1000);
    const jobs = await C('EmailJobs')
      .find({
        complexId: complex._id,
        $and: [
          { $or: [{ category: 'filipeta' }, { category: null }, { category: { $exists: false } }] },
          { $or: [{ sentAt: { $gte: since } }, { createdAt: { $gte: since } }, { updatedAt: { $gte: since } }] },
        ],
      })
      .project({ _id: 1, toEmail: 1, toName: 1, apartmentId: 1, apartmentConsumptionReportId: 1, dealershipReadingId: 1, status: 1, errorMessage: 1, createdAt: 1, updatedAt: 1, sentAt: 1, createdByUserId: 1, monthRef: 1, yearRef: 1, subject: 1 })
      .toArray();

    // Tipo da conta de cada job (inclui contas de água fria, para o quadro geral).
    const missingReportIds = [...new Set(jobs.map((j) => j.apartmentConsumptionReportId).filter((id) => id && !reportById.has(String(id))))];
    const extraReports = missingReportIds.length
      ? await C('ApartmentConsumptionReports').find({ _id: { $in: missingReportIds } }).project({ _id: 1, utilityType: 1 }).toArray()
      : [];
    const utilOfReport = new Map([...reports, ...extraReports].map((r) => [String(r._id), r.utilityType ?? 'water']));

    const userIds = [...new Set(jobs.map((j) => j.createdByUserId).filter(Boolean))];
    let users = [];
    for (const coll of ['User', 'Users', 'users']) {
      try {
        users = await C(coll).find({ _id: { $in: userIds } }).project({ _id: 1, name: 1, email: 1 }).toArray();
        if (users.length) break;
      } catch { /* coleção não existe */ }
    }
    const userName = new Map(users.map((u) => [String(u._id), u.name || u.email]));

    console.log(`\n3) FILIPETAS DOS ÚLTIMOS ${DAYS} DIAS (dia do envio, horário de Brasília)`);
    const summary = new Map();
    for (const j of jobs) {
      const day = j.sentAt ? daySP(j.sentAt) : `(${j.status})`;
      const util = LABEL[utilOfReport.get(String(j.apartmentConsumptionReportId)) ?? 'water'];
      const a = aptById.get(String(j.apartmentId));
      const b = blockName.get(String(a?.blockId)) ?? '-';
      const resend = j.sentAt && j.createdAt && new Date(j.sentAt) - new Date(j.createdAt) > 6 * 3600 * 1000 ? ' REENVIO' : '';
      const key = `${day} | ${j.status} | ${util} | bloco ${b}${resend}`;
      summary.set(key, (summary.get(key) || 0) + 1);
    }
    for (const [k, v] of [...summary.entries()].sort()) console.log(`  ${k}: ${v}`);

    // 4) Afetados
    console.log('\n4) FILIPETAS DE ÁGUA QUENTE/GÁS PARA UNIDADES SEM O MEDIDOR');
    const affected = jobs.filter((j) => {
      const r = reportById.get(String(j.apartmentConsumptionReportId));
      return r && !hasMeter(r.apartmentId, r.utilityType);
    });
    const affectedSent = affected.filter((j) => j.status === 'sent');
    const affectedPending = affected.filter((j) => j.status === 'pending');
    console.log(`  Enviadas: ${affectedSent.length} e-mail(s) para ${new Set(affectedSent.map((j) => String(j.apartmentId))).size} unidade(s)`);
    console.log(`  Ainda na fila: ${affectedPending.length}`);
    for (const j of affectedSent.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt))) {
      const r = reportById.get(String(j.apartmentConsumptionReportId));
      console.log(
        `  - ${aptLabel(j.apartmentId)} | ${j.toEmail} | ${LABEL[r.utilityType]} ${j.monthRef}/${j.yearRef}` +
          ` | criado ${timeSP(j.createdAt)} | enviado ${timeSP(j.sentAt)}` +
          ` | disparado por ${userName.get(String(j.createdByUserId)) ?? j.createdByUserId ?? '-'}`,
      );
    }

    // ---- Correção ----
    if (affectedPending.length) {
      console.log(`\n>> Cancelar ${affectedPending.length} filipeta(s) pendente(s) para unidades sem o medidor`);
      if (APPLY) {
        const r = await C('EmailJobs').updateMany(
          { _id: { $in: affectedPending.map((j) => j._id) }, status: 'pending' },
          { $set: { status: 'cancelled', errorMessage: 'Unidade sem medidor do tipo da filipeta (correção manual)', sentAt: new Date(), updatedAt: new Date() } },
        );
        console.log(`   cancelados: ${r.modifiedCount}`);
      }
    }

    if (BLOCK && REVERT_TO) {
      const block = blocks.find((b) => normalize(b.name) === normalize(BLOCK));
      if (!block) {
        console.log(`\n>> Bloco "${BLOCK}" não encontrado. Blocos: ${blocks.map((b) => b.name).join(', ')}`);
      } else {
        const blockAptIds = apartments.filter((a) => String(a.blockId) === String(block._id)).map((a) => a._id);
        const hotTypeIds = typeMeters.filter((t) => utilOfType.get(String(t._id)) === 'hot_water').map((t) => t._id);
        const targetType =
          typeMeters.find((t) => !t.deletedAt && normalize(t.name) === normalize(LABEL[REVERT_TO])) ||
          typeMeters.find((t) => !t.deletedAt && utilOfType.get(String(t._id)) === REVERT_TO);
        const blockMeters = meters.filter((m) => blockAptIds.some((id) => String(id) === String(m.apartmentId)) && hotTypeIds.some((id) => String(id) === String(m.typeMeterId)));
        const blockReports = reports.filter((r) => r.utilityType === 'hot_water' && blockAptIds.some((id) => String(id) === String(r.apartmentId)));
        // Não pode haver duas contas do mesmo tipo/mês na unidade.
        const taken = await C('ApartmentConsumptionReports')
          .find({ apartmentId: { $in: blockAptIds }, utilityType: REVERT_TO })
          .project({ apartmentId: 1, monthRef: 1, yearRef: 1 })
          .toArray();
        const takenKeys = new Set(taken.map((r) => `${r.apartmentId}|${r.yearRef}|${r.monthRef}`));
        const movable = blockReports.filter((r) => !takenKeys.has(`${r.apartmentId}|${r.yearRef}|${r.monthRef}`));

        console.log(`\n>> Bloco ${block.name}: voltar Água Quente -> ${LABEL[REVERT_TO]}`);
        console.log(`   medidores: ${blockMeters.length} (${blockMeters.map((m) => m.register).slice(0, 15).join(', ')}${blockMeters.length > 15 ? ', ...' : ''})`);
        console.log(`   contas por unidade: ${movable.length}${blockReports.length - movable.length ? ` (${blockReports.length - movable.length} ficam: já existe conta de ${LABEL[REVERT_TO]} no mês)` : ''}`);
        if (!targetType) console.log(`   !! Tipo de medidor "${LABEL[REVERT_TO]}" não encontrado; medidores não serão alterados.`);

        if (APPLY) {
          if (targetType && blockMeters.length) {
            const r = await C('Meters').updateMany(
              { _id: { $in: blockMeters.map((m) => m._id) }, typeMeterId: { $in: hotTypeIds } },
              { $set: { typeMeterId: targetType._id, updatedAt: new Date() } },
            );
            console.log(`   medidores alterados: ${r.modifiedCount}`);
          }
          let n = 0;
          for (const r of movable) {
            const consumo = Number(r.consumption ?? 0);
            const valor = Number(r.totalUnit ?? 0);
            const set = { utilityType: REVERT_TO, consumption: consumo, totalUnit: valor, updatedAt: new Date() };
            if (REVERT_TO === 'gas') Object.assign(set, { consumptionGasValue: consumo, totalGasValue: valor });
            const res = await C('ApartmentConsumptionReports').updateOne({ _id: r._id, utilityType: 'hot_water' }, { $set: set });
            n += res.modifiedCount;
          }
          console.log(`   contas alteradas: ${n}`);
        }
      }
    }
    console.log('');
  }

  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
