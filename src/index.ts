#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const OURA_API = 'https://api.ouraring.com/v2/usercollection';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const token = process.env.OURA_TOKEN;
if (!token) {
  console.error(
    'oura-mcp: missing OURA_TOKEN environment variable.\n' +
      'Create a personal access token at https://cloud.ouraring.com/personal-access-tokens ' +
      'and export it as OURA_TOKEN.',
  );
  process.exit(1);
}

function isoDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const dateRange = {
  start_date: z
    .string()
    .regex(DATE_RE, 'expected YYYY-MM-DD')
    .optional()
    .describe('Start date (YYYY-MM-DD). Defaults to yesterday.'),
  end_date: z
    .string()
    .regex(DATE_RE, 'expected YYYY-MM-DD')
    .optional()
    .describe('End date (YYYY-MM-DD), inclusive. Defaults to today.'),
};

async function ouraGet(
  endpoint: string,
  start: string | undefined,
  end: string | undefined,
): Promise<Record<string, unknown>[]> {
  const params = new URLSearchParams({
    start_date: start ?? isoDate(-1),
    end_date: end ?? isoDate(0),
  });
  const res = await fetch(`${OURA_API}/${endpoint}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });

  if (res.status === 401) {
    throw new Error('Oura API rejected the token (401). Check OURA_TOKEN.');
  }
  if (res.status === 429) {
    throw new Error('Oura API rate limit hit (429). Try again in a few minutes.');
  }
  if (!res.ok) {
    throw new Error(`Oura API error: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as { data?: Record<string, unknown>[] };
  return body.data ?? [];
}

type Day = Record<string, unknown>;

const pickSleep = (d: Day) => ({
  day: d.day,
  score: d.score,
  contributors: d.contributors,
});

const pickReadiness = (d: Day) => ({
  day: d.day,
  score: d.score,
  temperature_deviation: d.temperature_deviation,
  contributors: d.contributors,
});

const pickActivity = (d: Day) => ({
  day: d.day,
  score: d.score,
  steps: d.steps,
  active_calories: d.active_calories,
  total_calories: d.total_calories,
  target_calories: d.target_calories,
  contributors: d.contributors,
});

const server = new McpServer({ name: 'oura-mcp', version: '0.1.0' });

function toolResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

server.registerTool(
  'get_sleep',
  {
    description:
      'Daily sleep summary from the Oura Ring: overall sleep score and its contributors (deep sleep, REM, latency, efficiency, restfulness, timing) per day.',
    inputSchema: dateRange,
  },
  async ({ start_date, end_date }) => {
    try {
      const data = await ouraGet('daily_sleep', start_date, end_date);
      return toolResult(data.map(pickSleep));
    } catch (error) {
      return toolError(error);
    }
  },
);

server.registerTool(
  'get_readiness',
  {
    description:
      'Daily readiness summary from the Oura Ring: readiness score, body temperature deviation, and contributors (HRV balance, resting heart rate, recovery index, sleep balance) per day.',
    inputSchema: dateRange,
  },
  async ({ start_date, end_date }) => {
    try {
      const data = await ouraGet('daily_readiness', start_date, end_date);
      return toolResult(data.map(pickReadiness));
    } catch (error) {
      return toolError(error);
    }
  },
);

server.registerTool(
  'get_activity',
  {
    description:
      'Daily activity summary from the Oura Ring: activity score, steps, calories (active, total, target), and contributors per day.',
    inputSchema: dateRange,
  },
  async ({ start_date, end_date }) => {
    try {
      const data = await ouraGet('daily_activity', start_date, end_date);
      return toolResult(data.map(pickActivity));
    } catch (error) {
      return toolError(error);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
