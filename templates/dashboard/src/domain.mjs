export function summarizeSeries(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { count: 0, total: 0, average: 0, min: null, max: null, deltaPercent: null };
  }
  const values = points.map((p) => {
    if (typeof p?.value !== 'number' || !Number.isFinite(p.value)) {
      throw new Error('Metric value must be a finite number.');
    }
    return p.value;
  });
  const total = values.reduce((a, b) => a + b, 0);
  const first = values[0];
  const last = values[values.length - 1];
  const deltaPercent = first === 0 ? null : Number((((last - first) / first) * 100).toFixed(2));
  return {
    count: values.length,
    total,
    average: Number((total / values.length).toFixed(2)),
    min: Math.min(...values),
    max: Math.max(...values),
    deltaPercent,
  };
}

export function createMetricsStore() {
  const series = new Map([
    [
      'orders',
      [
        { label: 'Mon', value: 12 },
        { label: 'Tue', value: 15 },
        { label: 'Wed', value: 18 },
      ],
    ],
  ]);

  return {
    listNames() {
      return [...series.keys()];
    },
    getSummary(name) {
      const points = series.get(name) ?? [];
      return { name, points: [...points], summary: summarizeSeries(points) };
    },
    record(name, label, value) {
      if (typeof name !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(name)) {
        throw new Error('Metric name must be 1-40 alphanumeric/dash/underscore characters.');
      }
      if (typeof label !== 'string' || !label.trim() || label.length > 40) {
        throw new Error('Label is required (max 40 chars).');
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Value must be a finite number.');
      }
      const list = series.get(name) ?? [];
      list.push({ label: label.trim(), value });
      series.set(name, list);
      return this.getSummary(name);
    },
  };
}
