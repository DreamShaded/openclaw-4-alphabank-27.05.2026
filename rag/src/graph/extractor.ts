import { chatJSON } from '../llm';

function requireGraphModel(): string {
  const m = process.env.GRAPH_LLM_MODEL;
  if (!m) {
    throw new Error('GRAPH_LLM_MODEL не задан. Укажи модель для entity extraction в .env, например moonshot-v1-8k.');
  }
  return m;
}
import { logger } from '../logger';
import type { Chunk } from '../chunker';
import type { EntityType } from './store';

export type ExtractedEntity = { type: EntityType; name: string };
export type ExtractedRelation = { src: string; dst: string; rel: string };
export type ExtractedFacts = {
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
};

const SYSTEM = `Ты извлекаешь сущности и связи из фрагмента русскоязычной рабочей заметки (daily-запись, протокол встречи, ADR). Возвращай СТРОГО JSON следующей формы:
{
  "entities": [
    {"type": "person|project|tech|decision|adr|sprint|tag|concept|event|time|commitment", "name": "..."},
    ...
  ],
  "relations": [
    {"src": "имя_сущности_A", "dst": "имя_сущности_B", "rel": "MENTIONS|PROMISED_BY|BLOCKED_BY|DECIDED|RELATED_TO|PART_OF|ASSIGNED_TO"},
    ...
  ]
}

Правила:
- person — имена людей (Анна, Сергей, Игорь и т.п.), нормализуй к именительному падежу
- project — названия проектов и модулей (integration-module, calendar-feature)
- tech — технологии, библиотеки, термины (BGE-M3, pgvector, Qdrant, RRF)
- decision — конкретные решения, договорённости («использовать sparse weights»)
- adr — Architectural Decision Records (ADR-003)
- sprint — итерации (sprint-21)
- tag — теги из frontmatter
- concept — прочие понятия и темы
- event — события (релизы, спринт-демо, встречи, конференции)
- time — даты, временные интервалы («2026-Q1», «14 апреля», «следующая неделя»)
- commitment — обещания с дедлайном («Анна обещала к пятнице»), задачи с ответственным и сроком
- relations связывают сущности по их name из массива entities
- НЕ выдумывай — извлекай только то, что прямо в тексте
- НЕ возвращай дубликаты`;

const QUERY_SYSTEM = `Извлеки из пользовательского вопроса конкретные именованные сущности, которые могут существовать в корпусе рабочих заметок (имена людей, названия проектов, технологий, ADR, спринтов, тегов). Возвращай СТРОГО JSON:
{
  "names": ["...", "..."]
}
Не выдумывай. Если вопрос абстрактный и сущностей нет — верни пустой массив. Не включай общие слова («архитектура», «решение») — только конкретные имена.`;

export async function extractQueryEntities(question: string): Promise<string[]> {
  try {
    const result = await chatJSON<{ names: string[] }>(
      [
        { role: 'system', content: QUERY_SYSTEM },
        { role: 'user', content: question },
      ],
      { temperature: 0.1, maxTokens: 300, model: requireGraphModel() },
    );
    return Array.isArray(result.names) ? result.names.filter((s) => typeof s === 'string' && s.length > 0) : [];
  } catch (err) {
    logger.warn({ err }, 'query entity extraction failed');
    return [];
  }
}

export async function extractFacts(chunk: Chunk): Promise<ExtractedFacts> {
  const frontmatter = JSON.stringify(chunk.frontmatter ?? {}, null, 0);
  const input = `Фрагмент из файла ${chunk.filePath}, секция «${chunk.heading}».\nFrontmatter: ${frontmatter}\n\nТекст:\n${chunk.text.slice(0, 2000)}`;
  try {
    const result = await chatJSON<ExtractedFacts>(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: input },
      ],
      { temperature: 0.1, maxTokens: 1200, model: requireGraphModel() },
    );
    const entities = Array.isArray(result.entities) ? result.entities.filter((e) => e && e.name && e.type) : [];
    const relations = Array.isArray(result.relations) ? result.relations.filter((r) => r && r.src && r.dst && r.rel) : [];
    return { entities, relations };
  } catch (err) {
    logger.warn({ err, file: chunk.filePath }, 'entity extraction failed, skipping chunk');
    return { entities: [], relations: [] };
  }
}
