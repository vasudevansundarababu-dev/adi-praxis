import { SkillsScreen } from '@praxis/screen-parts';
import character from '@praxis/screen-parts/assets/skills-character.webp';

export const metadata = { title: 'Skills' };

export default function SkillsPage() {
  return (
    <>
      <h1 className="font-display text-2xl font-semibold text-ink">Skills</h1>
      <SkillsScreen skills={[]} runsIn={process.env.K_SERVICE ? 'gcp' : 'local'} characterSrc={character.src} />
    </>
  );
}
