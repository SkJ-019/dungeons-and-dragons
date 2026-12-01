// Imports the 2024 System Reference Document data into src/data/srd.
// Run: node scripts/import-srd.mjs
import { writeFile, mkdir } from "node:fs/promises";

const BASE = "https://raw.githubusercontent.com/5e-bits/5e-database/main/src/2024/en/5e-SRD-";
const OUT = new URL("../src/data/srd/", import.meta.url);
const get = async (name) => {
  const r = await fetch(`${BASE}${name}.json`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
};
const clean = (s) => (s ?? "").replace(/([a-z])- ([a-z])/g, "$1$2").trim();
const COIN = { cp: 1, sp: 10, ep: 50, gp: 100, pp: 1000 };
const save = async (name, data) => {
  await writeFile(new URL(`${name}.json`, OUT), JSON.stringify(data));
  console.log(name, Array.isArray(data) ? data.length : Object.keys(data).length);
};

await mkdir(OUT, { recursive: true });
const [bg, classes, equip, feats, features, levels, species, spells, traits, sub, monsters] = await Promise.all(
  ["Backgrounds", "Classes", "Equipment", "Feats", "Features", "Levels", "Species", "Spells", "Traits", "Subspecies", "Monsters"].map(get),
);

const skill = (i) => i.replace(/^skill-/, "");
// Flatten the first (A) equipment bundle: concrete items plus any money.
function bundles(options) {
  const out = [];
  for (const group of options ?? [])
    for (const opt of group.from?.options ?? []) {
      const items = [];
      let cp = 0;
      const walk = (o) => {
        if (o.option_type === "multiple") o.items.forEach(walk);
        else if (o.option_type === "counted_reference") items.push({ index: o.of.index, name: o.of.name, qty: o.count });
        else if (o.option_type === "reference") items.push({ index: o.item.index, name: o.item.name, qty: 1 });
        else if (o.option_type === "money") cp += o.count * (COIN[o.unit] ?? 100);
        else if (o.option_type === "choice") items.push({ index: "", name: o.choice?.desc ?? "Choice", qty: o.choice?.choose ?? 1 });
      };
      walk(opt);
      out.push({ desc: group.desc, items, cp });
    }
  return out;
}

await save("backgrounds", bg.map((b) => ({
  index: b.index, name: b.name,
  abilities: b.ability_scores.map((a) => a.index),
  feat: b.feat?.index, featName: b.feat?.name,
  skills: b.proficiencies.filter((p) => p.index.startsWith("skill-")).map((p) => skill(p.index)),
  tools: b.proficiencies.filter((p) => !p.index.startsWith("skill-")).map((p) => p.name),
  bundles: bundles(b.equipment_options),
})));

await save("classes", classes.map((c) => ({
  index: c.index, name: c.name, hitDie: c.hit_die,
  saves: c.saving_throws.map((s) => s.index),
  proficiencies: c.proficiencies.filter((p) => !p.index.startsWith("saving-throw")).map((p) => p.name),
  skillChoose: c.proficiency_choices?.find((p) => p.from?.options?.some((o) => o.item?.index?.startsWith("skill-")))?.choose ?? 2,
  skillOptions: (c.proficiency_choices ?? []).flatMap((p) => p.from?.options ?? []).map((o) => o.item?.index).filter((i) => i?.startsWith("skill-")).map(skill),
  spellAbility: c.spellcasting?.spellcasting_ability?.index ?? null,
  bundles: bundles(c.starting_equipment_options),
})));

await save("levels", levels.filter((l) => l.class && !l.subclass).map((l) => ({
  cls: l.class.index, level: l.level, prof: l.prof_bonus,
  features: (l.features ?? []).map((f) => f.index), spec: l.class_specific ?? null,
  cantrips: l.spellcasting?.cantrips_known ?? 0,
  prepared: l.spellcasting?.prepared_spells ?? l.spellcasting?.spells_known ?? 0,
  slots: Array.from({ length: 9 }, (_, i) => l.spellcasting?.[`spell_slots_level_${i + 1}`] ?? 0),
})));

await save("features", features.map((f) => ({ index: f.index, name: f.name, cls: f.class?.index, subclass: f.subclass?.index ?? null, level: f.level?.level ?? Number(String(f.level?.index ?? "").match(/(\d+)$/)?.[1] ?? 0), desc: clean(f.description ?? f.desc) })));
await save("feats", feats.map((f) => ({ index: f.index, name: f.name, type: f.type, desc: clean(f.description) })));
await save("species", species.map((s) => ({ index: s.index, name: s.name, size: s.size ?? "Medium", speed: s.speed, traits: s.traits.map((t) => t.index), lineages: sub.filter((x) => x.species?.index === s.index).map((x) => ({ index: x.index, name: x.name, traits: x.traits.filter((t) => (t.level ?? 1) <= 1).map((t) => t.index) })) })));
await save("traits", traits.map((t) => ({ index: t.index, name: t.name, desc: clean(t.description) })));
await save("equipment", equip.map((e) => ({
  index: e.index, name: e.name, cats: e.equipment_categories.map((c) => c.index),
  cp: e.cost ? Math.round(e.cost.quantity * (COIN[e.cost.unit] ?? 100)) : 0, weight: e.weight ?? 0,
  damage: e.damage?.damage_dice ?? null, damageType: e.damage?.damage_type?.index ?? null, versatile: e.two_handed_damage?.damage_dice ?? null,
  range: e.throw_range ?? e.range ?? null, props: (e.properties ?? []).map((p) => p.index), mastery: e.mastery?.index ?? null,
  ac: e.armor_class ?? null, strMin: e.str_minimum ?? 0, stealthDis: !!e.stealth_disadvantage,
})));
await save("spells", spells.map((s) => ({ index: s.index, name: s.name, level: s.level, school: s.school?.name, classes: s.classes.map((c) => c.index), time: s.casting_time, ritual: s.ritual, range: s.range, components: s.components, duration: s.duration, concentration: s.concentration, attack: s.attack_type ?? null, dmg: s.damage ?? null, dc: s.dc?.dc_type?.index ?? null, desc: clean(s.description), higher: clean(s.higher_level) })));
await save("monsters", monsters.map((m) => ({ index: m.index, name: m.name, size: m.size, type: m.type, cr: m.challenge_rating, xp: m.xp, ac: m.armor_class?.[0]?.value, hp: m.hit_points, speed: m.speed, str: m.strength, dex: m.dexterity, con: m.constitution, int: m.intelligence, wis: m.wisdom, cha: m.charisma, traits: (m.special_abilities ?? []).map((a) => ({ name: a.name, desc: a.desc })), actions: (m.actions ?? []).map((a) => ({ name: a.name, desc: a.desc })) })));
