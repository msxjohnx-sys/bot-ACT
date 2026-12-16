export interface FeatureDefinition {
  key: string;
  defaultEnabled: boolean;
  defaultLimits: Readonly<Record<string, number>>;
}

export class FeatureRegistry {
  private readonly definitions = new Map<string, FeatureDefinition>();

  register(definition: FeatureDefinition): void {
    if (!/^[a-z][a-z0-9-]*$/.test(definition.key)) {
      throw new Error(`Invalid feature key: ${definition.key}`);
    }
    if (this.definitions.has(definition.key)) {
      throw new Error(`Feature already registered: ${definition.key}`);
    }
    for (const [name, value] of Object.entries(definition.defaultLimits)) {
      if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(`Invalid default limit "${name}" for feature "${definition.key}"`);
      }
    }

    this.definitions.set(
      definition.key,
      Object.freeze({
        ...definition,
        defaultLimits: Object.freeze({ ...definition.defaultLimits }),
      }),
    );
  }

  get(key: string): FeatureDefinition | undefined {
    return this.definitions.get(key);
  }

  list(): FeatureDefinition[] {
    return [...this.definitions.values()];
  }
}
