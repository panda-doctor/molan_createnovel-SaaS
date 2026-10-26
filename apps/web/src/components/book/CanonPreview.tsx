import { ShieldCheck, Users, Globe2, Swords } from 'lucide-react';
import type { Canon } from '../../lib/types';

export function CanonPreview({ canon }: { canon: Canon }) {
  const worldview = canon.worldview ?? {};
  const heroes = canon.protagonist_team ?? [];
  const villains = canon.antagonist_profiles ?? [];
  const rules = canon.invariant_rules ?? [];
  const region = worldview.era_and_region ?? {};

  return (
    <div className="space-y-4">
      {canon.orientation ? (
        <p className="flex flex-wrap items-center gap-2 text-[11.5px] leading-relaxed text-ink-soft">
          <span className="chip border-teal-600/20 bg-teal-600/[0.06] text-teal-700">本次人设取向</span>
          {canon.orientation}
        </p>
      ) : null}

      <section className="rounded-xl border border-ink/10 bg-white/80 p-4">
        <div className="flex items-center gap-2 text-teal-700">
          <Globe2 size={15} />
          <h3 className="text-[13px] font-medium">世界观</h3>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
          {[region.era, region.region, region.society].filter(Boolean).join(' · ') || '—'}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(worldview.core_rules ?? []).slice(0, 3).map((rule) => (
            <span key={rule.rule} className="chip border-ink/10 bg-paper text-ink-soft">{rule.rule.slice(0, 18)}</span>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-ink/10 bg-white/80 p-4">
        <div className="flex items-center gap-2 text-teal-700">
          <Users size={15} />
          <h3 className="text-[13px] font-medium">主角团</h3>
        </div>
        <div className="mt-2.5 space-y-2">
          {heroes.slice(0, 4).map((hero) => (
            <div key={hero.id} className="flex items-start gap-2">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-teal-600/10 text-[11px] font-medium text-teal-700">
                {hero.name?.slice(0, 1)}
              </span>
              <div className="min-w-0">
                <p className="text-[12.5px] font-medium">
                  {hero.name}
                  <span className="ml-1.5 text-[11px] font-normal text-ink-faint">{hero.role}</span>
                </p>
                <p className="mt-0.5 truncate text-[11.5px] text-ink-soft">{hero.personality}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {villains.length ? (
        <section className="rounded-xl border border-ink/10 bg-white/80 p-4">
          <div className="flex items-center gap-2 text-clay">
            <Swords size={15} />
            <h3 className="text-[13px] font-medium">反派</h3>
          </div>
          {villains.slice(0, 2).map((villain) => (
            <div key={villain.id} className="mt-2">
              <p className="text-[12.5px] font-medium">{villain.name}<span className="ml-1.5 text-[11px] font-normal text-ink-faint">{villain.role}</span></p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-soft">{villain.mask_identity}</p>
            </div>
          ))}
        </section>
      ) : null}

      <section className="rounded-xl border border-moss/20 bg-moss/[0.04] p-4">
        <div className="flex items-center gap-2 text-moss">
          <ShieldCheck size={15} />
          <h3 className="text-[13px] font-medium">不可违背的铁律</h3>
        </div>
        <ul className="mt-2.5 space-y-1.5">
          {rules.map((rule) => (
            <li key={rule} className="flex gap-2 text-[12px] leading-relaxed text-ink-soft">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-moss" />
              {rule}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
