// Made-up devices that change plans in random order, and people who choose between them (VW-1304).
//
// Every change writes its own number into the program's description, so a plan says which changes
// went into it. A change that is in no plan at the end, and that nobody passed over, was lost
// without a word.

import { canonicalJson } from '../document/canonical-json.js';
import { type Sha256 } from '../document/version.js';
import { SyncUnreachableError, type ParkedDocument } from '../engine/ports.js';
import {
  deleteExercise,
  editExercise,
  madeUpExercise,
  madeUpPlan,
  madeUpSchedule,
} from '../plan/__tests__/made-up-plan.js';
import { arrangePlan, planProblems, type PlanBody } from '../plan/schema.js';
import { type VersionServer } from '../version-server.js';
import { DeviceDied, type RunHook } from './device.js';
import { createMemoryServer } from './memory-server.js';
import { PlanDevice, type PlanStore } from './plan-device.js';
import { seededRandom, type Random } from './random.js';

export interface PlanSimulationOptions {
  readonly seed: number;
  readonly devices: number;
  readonly steps: number;
  readonly sha256: Sha256;
  /** In memory unless given. */
  readonly makeStore?: () => PlanStore;
}

const DOC = 'program-1';
const MAX_ROUNDS = 12;

const changesIn = (body: PlanBody | undefined): string[] =>
  body?.program.description?.split(' ') ?? [];

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  [...a].sort().join() === [...b].sort().join();

export class PlanSimulation {
  readonly server: VersionServer;
  readonly devices: PlanDevice[];
  readonly log: string[] = [];
  /** Broken promises noticed along the way. */
  private readonly broken: string[] = [];
  private readonly random: Random;
  private made = 0;
  /** Answers people gave: the changes in the plan they chose, and those only the others had. */
  private readonly answers: { chosen: string; passedOver: string[] }[] = [];

  constructor(private readonly options: PlanSimulationOptions) {
    this.random = seededRandom(options.seed);
    this.server = createMemoryServer({ sha256: options.sha256 });
    this.devices = ['ipad', 'mac', 'phone']
      .slice(0, options.devices)
      .map((name) => new PlanDevice(name, this.server, options.sha256, options.makeStore?.()));
  }

  async run(): Promise<void> {
    this.devices[0]!.store.add(DOC, madeUpPlan());
    await this.settle();
    for (let i = 0; i < this.options.steps; i += 1) await this.step();
    for (const device of this.devices) device.online = true;
    await this.settle();
  }

  /** Lets every device sync until nothing moves. */
  async settle(): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      let moved = 0;
      for (const device of this.devices) {
        const report = await this.syncWatched(device);
        moved += report === null ? 1 : report.sent + report.merged + report.applied;
      }
      if (moved === 0) return;
    }
    throw new Error('the devices never stopped sending');
  }

  /** People answer whatever is asked, one after the other, until nothing is. */
  async answerAll(): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const device = this.random.pick(this.devices);
      const question = device.question(DOC);
      if (question === undefined) return;
      await this.answer(device, question);
      await this.settle();
    }
    throw new Error('the questions never ended');
  }

  private async step(): Promise<void> {
    const device = this.random.pick(this.devices);
    const kind = this.random.below(10);
    if (kind < 4) return this.edit(device);
    if (kind === 4) {
      device.online = !device.online;
      return this.note(device, device.online ? 'is back online' : 'goes offline');
    }
    const question = device.question(DOC);
    if (kind === 5 && question !== undefined) return this.answer(device, question);
    if (kind === 6) {
      await Promise.all(this.devices.map(async (each) => each.sync()));
      return void this.log.push('all sync at once');
    }
    await this.syncBadly(device);
  }

  private edit(device: PlanDevice): void {
    const plan = device.plan(DOC);
    if (plan === undefined) return;
    this.made += 1;
    const n = this.made;
    const empty = plan.exercises.length === 0;
    const lift = empty ? '' : this.random.pick(plan.exercises).id;
    const kind = empty ? 2 : this.random.below(4);
    device.store.edit(DOC, (body) => {
      const description = [...changesIn(body), n].join(' ');
      const numbered = { ...body, program: { ...body.program, description } };
      if (kind === 0) return deleteExercise(numbered, lift);
      if (kind === 1) return editExercise(numbered, lift, { target_sets: n });
      if (kind === 2) {
        const added = madeUpExercise(`added-${n}`, 'workout-2');
        return { ...numbered, exercises: [...body.exercises, added] };
      }
      const seq = Math.max(...body.schedules.map((row) => row.seq)) + 1;
      const moved = madeUpSchedule(`moved-${n}`, 'block-1', seq, '2026-03-09');
      return { ...numbered, schedules: [...body.schedules, moved] };
    });
    this.note(device, `makes change ${n}`);
  }

  private async answer(device: PlanDevice, question: ParkedDocument): Promise<void> {
    const offers = await device.offers(question);
    const chosen = this.random.pick(offers);
    const others = offers.filter((offer) => offer !== chosen);
    const own = changesIn(chosen.body);
    if (!(await device.choose(question, chosen.versionId))) {
      this.broken.push(`${device.name} could not answer its own question`);
    }
    const passedOver = others
      .flatMap(({ body }) => changesIn(body))
      .filter((n) => !own.includes(n));
    this.answers.push({ chosen: own.join(' '), passedOver });
    this.note(device, `chooses [${own.join(' ')}] over [${passedOver.join(' ')}]`);
  }

  private async syncBadly(device: PlanDevice): Promise<void> {
    const kind = this.random.pick(['whole', 'dies', 'loses the network']);
    const at = this.random.below(30);
    let step = 0;
    const hook: RunHook = (name) => {
      step += 1;
      if (kind === 'whole' || step - 1 !== at) return;
      if (kind === 'dies') throw new DeviceDied(name);
      if (/^(push|changes|version)/.test(name)) throw new SyncUnreachableError();
    };
    await this.syncWatched(device, hook);
    this.note(device, `syncs (${kind} at ${at})`);
  }

  /** Runs sync, and checks that an open question left the plan on the screen alone. */
  private async syncWatched(device: PlanDevice, hook?: RunHook) {
    const before = device.plan(DOC);
    const answered = this.answers.length;
    const report = await device.sync(hook).catch((error: unknown) => {
      if (error instanceof DeviceDied) return null;
      throw error;
    });
    const after = device.plan(DOC);
    const lost = changesIn(before).filter((n) => !changesIn(after).includes(n));
    if (answered === 0 && lost.length > 0) {
      this.broken.push(`${device.name} stopped showing ${lost.join(' ')} though nobody chose`);
    }
    return report;
  }

  private note(device: PlanDevice, text: string): void {
    this.log.push(`${device.name} ${text}`);
  }

  /** What is wrong while questions may be open: each device shows the one plan, or asks about all. */
  async problems(): Promise<string[]> {
    const { documents } = await this.server.documents();
    // Versions that say the same are one plan to the lifter.
    const open = [...new Set(documents[0]!.heads.map((head) => head.bodyHash))];
    const problems = this.devices.flatMap((device) => {
      const question = device.question(DOC);
      const asked = question?.heads.map((head) => head.bodyHash) ?? [];
      const whole = question?.question?.versions.map((version) => version.bodyHash) ?? [];
      if (open.length === 1) return question ? [`${device.name} asks about a settled plan`] : [];
      return sameSet(asked, open) && sameSet(whole, open)
        ? []
        : [`${device.name} does not ask about every open plan${this.standOf(device)}`];
    });
    return [...this.broken, ...problems];
  }

  private standOf(device: PlanDevice): string {
    const parked = device.store.parked.parkedDocuments().map(({ reason }) => reason);
    const unsent = planProblems(arrangePlan(device.plan(DOC)!));
    return ` (parked: ${parked.join()}; its own plan: ${unsent.join() || 'valid'})`;
  }

  /** What is wrong once every question is answered. */
  async finalProblems(): Promise<string[]> {
    const plans = this.devices.map((device) => canonicalJson(arrangePlan(device.plan(DOC)!)));
    const merges = await this.merges();
    const passedOver = this.answers
      .filter(({ chosen }) => merges.has(chosen))
      .flatMap((answer) => answer.passedOver);
    const accounted = new Set([...changesIn(this.devices[0]!.plan(DOC)), ...passedOver]);
    const lost = Array.from({ length: this.made }, (_, i) => String(i + 1)).filter(
      (n) => !accounted.has(n),
    );
    return [
      ...(await this.problems()),
      ...(new Set(plans).size > 1 ? ['the devices show different plans'] : []),
      ...lost.map((n) => `change ${n} vanished without a question`),
    ];
  }

  /** The changes in each version that closed two others. Only such a version is a real answer. */
  private async merges(): Promise<Set<string>> {
    const found = new Set<string>();
    for (let after = 0, more = true; more; ) {
      const page = await this.server.changes(after);
      for (const { versionId, parents } of page.versions) {
        if (parents.length < 2) continue;
        const { version } = await this.server.version(versionId);
        found.add(changesIn(version.body as PlanBody).join(' '));
      }
      [after, more] = [page.next, page.more];
    }
    return found;
  }
}
