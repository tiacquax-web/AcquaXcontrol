/**
 * Migração: "Água" passa a ser "Água Fria" e entra o tipo novo "Água Quente".
 *
 * O que o código já resolve sozinho (sem mexer no banco):
 *   - Leituras de concessionária (DealershipReadings.type) e relatórios
 *     (ApartmentConsumptionReports.utilityType) com "water" continuam "water",
 *     que agora é exibido como "Água Fria". Nada é reescrito.
 *   - O tipo novo "hot_water" (Água Quente) é um valor novo do enum.
 *
 * O que este script faz no banco (idempotente, pode rodar mais de uma vez):
 *   1. Garante os tipos de medidor "Água Fria" (AF) e "Água Quente" (AQ) ativos.
 *   2. Move os medidores do tipo genérico "Água" (AG) para "Água Fria" e
 *      desativa (soft delete) o tipo "Água". Nenhum medidor é apagado.
 *   3. Renomeia o serviço das concessionárias "água" para "água fria".
 *   4. Mostra um resumo (inclusive medidores que já eram "Água Quente").
 *
 * Por padrão roda em modo simulação (não grava nada). Para aplicar:
 *   DATABASE_URL="mongodb+srv://..." node scripts/migrate-agua-fria-quente.js --apply
 */

const { MongoClient } = require('mongodb');
const { randomUUID } = require('crypto');

const DATABASE_URL = process.env.DATABASE_URL;
const APPLY = process.argv.includes('--apply');

const normalize = (v) =>
  (v ?? '')
    .toString()
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

const NOT_DELETED = { $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] };

async function ensureTypeMeter(TypeMeters, { name, acronym }) {
  const all = await TypeMeters.find({}).toArray();
  const found =
    all.find((t) => normalize(t.name) === normalize(name) && !t.deletedAt) ||
    all.find((t) => normalize(t.name) === normalize(name)) ||
    all.find((t) => normalize(t.acronym) === normalize(acronym) && !t.deletedAt);

  if (found) {
    if (found.deletedAt) {
      console.log(`  • Reativando tipo "${found.name}" (${found._id})`);
      if (APPLY) await TypeMeters.updateOne({ _id: found._id }, { $set: { deletedAt: null, updatedAt: new Date() } });
    } else {
      console.log(`  • Tipo "${found.name}" (${found.acronym}) já existe: ${found._id}`);
    }
    return found._id;
  }

  const id = randomUUID();
  console.log(`  • Criando tipo "${name}" (${acronym}): ${id}`);
  if (APPLY) {
    const now = new Date();
    await TypeMeters.insertOne({ _id: id, name, acronym, createdAt: now, updatedAt: now, deletedAt: null });
  }
  return id;
}

async function main() {
  if (!DATABASE_URL) {
    console.error('Defina DATABASE_URL.');
    process.exit(1);
  }
  console.log(APPLY ? '=== APLICANDO MIGRAÇÃO ===' : '=== SIMULAÇÃO (nada será gravado; use --apply) ===');

  const client = new MongoClient(DATABASE_URL);
  await client.connect();
  const db = client.db();
  const TypeMeters = db.collection('TypeMeters');
  const Meters = db.collection('Meters');
  const Dealerships = db.collection('Dealerships');
  const DealershipReadings = db.collection('DealershipReadings');
  const Reports = db.collection('ApartmentConsumptionReports');

  try {
    // 1. Tipos de medidor
    console.log('\n1) Tipos de medidor');
    const coldId = await ensureTypeMeter(TypeMeters, { name: 'Água Fria', acronym: 'AF' });
    const hotId = await ensureTypeMeter(TypeMeters, { name: 'Água Quente', acronym: 'AQ' });

    // 2. Tipo genérico "Água" → "Água Fria"
    console.log('\n2) Medidores do tipo "Água" → "Água Fria"');
    const genericWater = (await TypeMeters.find(NOT_DELETED).toArray()).filter(
      (t) => t._id !== coldId && t._id !== hotId && (normalize(t.name) === 'agua' || normalize(t.acronym) === 'ag')
    );
    if (genericWater.length === 0) console.log('  • Nenhum tipo genérico "Água" ativo.');
    for (const t of genericWater) {
      const count = await Meters.countDocuments({ typeMeterId: t._id });
      console.log(`  • "${t.name}" (${t.acronym}) ${t._id}: ${count} medidor(es) serão movidos para Água Fria`);
      if (APPLY) {
        const res = await Meters.updateMany({ typeMeterId: t._id }, { $set: { typeMeterId: coldId, updatedAt: new Date() } });
        console.log(`    ✓ ${res.modifiedCount} medidor(es) atualizados`);
        await TypeMeters.updateOne({ _id: t._id }, { $set: { deletedAt: new Date(), updatedAt: new Date() } });
        console.log(`    ✓ tipo "${t.name}" desativado`);
      }
    }

    // 3. Serviço das concessionárias
    console.log('\n3) Concessionárias com serviço "água" → "água fria"');
    const dealerships = (await Dealerships.find(NOT_DELETED).toArray()).filter((d) => normalize(d.service) === 'agua');
    if (dealerships.length === 0) console.log('  • Nenhuma.');
    for (const d of dealerships) {
      console.log(`  • ${d.name} (${d._id})`);
      if (APPLY) await Dealerships.updateOne({ _id: d._id }, { $set: { service: 'água fria', updatedAt: new Date() } });
    }

    // 4. Resumo
    console.log('\n4) Resumo');
    const coldMeters = await Meters.countDocuments({ typeMeterId: coldId, ...NOT_DELETED });
    const hotMeters = await Meters.countDocuments({ typeMeterId: hotId, ...NOT_DELETED });
    const waterReadings = await DealershipReadings.countDocuments({ type: 'water', ...NOT_DELETED });
    const hotReadings = await DealershipReadings.countDocuments({ type: 'hot_water', ...NOT_DELETED });
    const waterReports = await Reports.countDocuments({ utilityType: 'water', ...NOT_DELETED });
    console.log(`  • Medidores Água Fria: ${coldMeters}${APPLY ? '' : ' (antes de mover os do tipo "Água")'}`);
    console.log(`  • Medidores Água Quente: ${hotMeters}`);
    console.log(`  • Leituras de concessionária de água fria (type=water): ${waterReadings} — sem alteração`);
    console.log(`  • Leituras de concessionária de água quente: ${hotReadings}`);
    console.log(`  • Relatórios de água fria (utilityType=water): ${waterReports} — sem alteração`);
    if (hotMeters > 0) {
      console.log('\n  ATENÇÃO: já existem medidores do tipo "Água Quente". Antes eles eram tratados como água');
      console.log('  na importação; agora só entram em leituras de concessionária do tipo Água Quente.');
    }
    console.log(APPLY ? '\nMigração concluída.' : '\nSimulação concluída. Rode com --apply para gravar.');
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
