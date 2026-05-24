import { CronJob } from "cron";
import { BotConfig } from "../config";
import { MeetingManager } from "./meetingManager";

export class MeetingScheduler {
  private readonly jobs: CronJob[] = [];

  constructor(
    private readonly config: BotConfig,
    private readonly meetingManager: MeetingManager,
  ) {}

  start(): void {
    this.jobs.push(
      new CronJob(
        "0 20 18 * * 1",
        () => void this.safeRun("scheduled-start", () =>
          this.meetingManager.startMeeting("schedule:monday-18:20"),
        ),
        null,
        true,
        this.config.timezone,
      ),
    );
  }

  stop(): void {
    for (const job of this.jobs) {
      job.stop();
    }
  }

  private async safeRun(
    label: string,
    action: () => Promise<{ message: string }>,
  ): Promise<void> {
    try {
      const result = await action();
      console.log(`${label}: ${result.message}`);
    } catch (error) {
      console.error(`${label} failed:`, error);
    }
  }
}
