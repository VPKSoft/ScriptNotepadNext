export type AutoSaverOptions = {
    /** How long to wait after a change in milliseconds. A new change starts the wait again. */
    delay: () => number;
    /** The longest time a change waits when changes keep coming. */
    maxWait: number;
    /** How long to wait after a failed save. */
    retryDelay: number;
    onError: (error: unknown) => void;
    onSaved?: () => void;
};

/** Saves after a pause in changes, at the latest after a given time, and one save at a time. */
export class AutoSaver {
    private dirty = false;
    private disposed = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private firstChange: number | undefined;
    private running: Promise<void> | undefined;
    private readonly save: () => Promise<void>;
    private readonly options: AutoSaverOptions;

    /** @param save Reads the contents to save synchronously when called. */
    constructor(save: () => Promise<void>, options: AutoSaverOptions) {
        this.save = save;
        this.options = options;
    }

    changed() {
        this.dirty = true;
        this.firstChange ??= Date.now();
        // A change during a save is scheduled when the save ends.
        if (this.running === undefined) {
            const latest = this.firstChange + this.options.maxWait - Date.now();
            this.schedule(Math.max(0, Math.min(this.options.delay(), latest)));
        }
    }

    /** Saves the pending changes now. Rejects if that fails. */
    async flush() {
        clearTimeout(this.timer);
        // A save already running may have started before the latest change.
        while (this.running !== undefined || this.dirty) {
            await this.run();
        }
    }

    /** Stops saving. Call {@link flush} first to keep the pending changes. */
    dispose() {
        this.disposed = true;
        clearTimeout(this.timer);
    }

    private schedule(wait: number) {
        clearTimeout(this.timer);
        if (!this.disposed) {
            // The failure has been reported in run().
            this.timer = setTimeout(() => void this.run().catch(() => undefined), wait);
        }
    }

    private run(): Promise<void> {
        this.running ??= this.saveOnce();
        return this.running;
    }

    private async saveOnce() {
        const since = this.firstChange;
        this.dirty = false;
        this.firstChange = undefined;
        let failed = false;
        try {
            await this.save();
            this.options.onSaved?.();
        } catch (error) {
            failed = true;
            this.dirty = true;
            this.firstChange = since;
            this.options.onError(error);
            throw error;
        } finally {
            this.running = undefined;
            if (this.dirty) {
                this.schedule(failed ? this.options.retryDelay : this.options.delay());
            }
        }
    }
}
