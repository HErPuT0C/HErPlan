// The card of one entity (F4-04): picture, name, type, the fields of its type with values, relations seen
// from this side, the variables it owns, and where it is used. Every change is saved at once and can be
// undone; there are no Save or Cancel buttons.

import { guardedDelete } from '../../state/deleteGuard';
import {
  ArrowRight,
  Copy,
  Eye,
  EyeOff,
  Files,
  Layers,
  MoreHorizontal,
  MoreVertical,
  Plus,
  Settings2,
  Trash,
  Variable as VariableIcon,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { JsonObject, ProjectData } from '../../core/project/types';
import { useStore } from '../../core/useStore';
import { t } from '../../i18n';
import { openDocument, openEntity, openTask, openVariables, revealInStory } from '../../state/navigation';
import type { OpenProject } from '../../state/project';
import { asEntity, listEntities, type WorldEntity } from '../../story/entities';
import { useGameFiles } from '../../state/gameFiles';
import { entityGame, setEntityGame, type EntityGame } from '../../story/game';
import { renameEverywhere, renameInCalls } from '../../story/usage';
import { fullName, listVariables, nameProblem, newVariable, VAR_TYPES, type VarType } from '../../story/variables';
import {
  addRelation,
  copyValues,
  deleteEntity,
  duplicateEntity,
  editRelation,
  entityUses,
  relationsOf,
  removeRelation,
  type EntityUse,
  type RelationView,
} from '../../world/entityOps';
import {
  isA,
  addCatalog,
  addField,
  CARD_SECTIONS,
  cardFields,
  cardShows,
  effectiveFields,
  FIELD_KINDS,
  filledCount,
  hiddenFields,
  hideField,
  inverseLabel,
  newField,
  ownFields,
  parsePairs,
  promoteField,
  rememberPair,
  removeField,
  setCardSection,
  setSection,
  showsSection,
  typesFile,
  typeTree,
  updateField,
  type CardSection,
  type EffectiveField,
  type FieldKind,
  type FieldOwner,
  type TypesFile,
} from '../../world/schema';
import type { FieldValue } from '../../world/values';
import { Button, Dialog, IconButton, Menu, toast, type MenuEntry } from '../components';
import { GameKeyField, NumberBlank, PaletteInput } from '../story/game';
import { faceItems } from '../story/paletteItems';
import { SoundButton } from '../story/PaletteSelect';
import { paletteName, paletteSpeaker } from '../../story/palette';
import { changeVariable, VAR_TYPE_NAMES } from '../story/VariablesPanel';
import { ValueInput } from '../story/ValueInput';
import { useDraft } from '../useDraft';
import { EntityLink, FieldInput } from './FieldInput';
import { ImageField } from './ImageField';
import { MentionText } from './MentionText';
import { FieldEditor } from './SchemaDialog';
import { FIELD_KIND_NAMES, typeName } from './typeNames';

function Section({ title, tools, children }: { title: string; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="insp-section">
      <div className="world-section-head">
        <h3 className="insp-heading">{title}</h3>
        {tools}
      </div>
      {children}
    </section>
  );
}

const SECTION_NAMES = {
  picture: 'schema.section.picture',
  description: 'schema.section.description',
  relations: 'schema.section.relations',
  variables: 'schema.section.variables',
  uses: 'schema.section.uses',
} as const satisfies Record<CardSection, string>;

/** A small "⋯" next to a field or a block of the card, with its menu. */
function ToolMenu({ label, entries }: { label: string; entries: MenuEntry[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <IconButton
        size="sm"
        className="world-tool"
        label={label}
        icon={<MoreVertical size={14} />}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right - 220, y: r.bottom + 4 });
        }}
      />
      {at && <Menu entries={entries} x={at.x} y={at.y} label={label} onClose={() => setAt(null)} />}
    </>
  );
}

/** Changes one entity file in one undo step; typing into the same field merges into one step. */
function useEntityEdit(project: OpenProject, id: string) {
  return (label: string, recipe: (e: JsonObject, d: ProjectData) => void, merge?: string) =>
    !project.readOnly &&
    project.store.dispatch(
      label,
      (d) => {
        const e = d.entities[id];
        if (e) recipe(e, d);
      },
      merge ? { mergeKey: `entity:${id}:${merge}` } : {},
    );
}

export function EntityPanel({
  project,
  entity,
  onClose,
}: {
  project: OpenProject;
  entity: WorldEntity;
  onClose: () => void;
}) {
  const { store, readOnly } = project;
  const types = useStore(store, (s) => s.types);
  const schema = typesFile({ types });
  const edit = useEntityEdit(project, entity.id);
  const name = useDraft(entity.name);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [copyFrom, setCopyFrom] = useState(false);
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState<{ owner: FieldOwner; field: string } | null>(null);
  const typeLabel = typeName(schema.types.find((x) => x.id === entity.type));

  const rename = (value: string) =>
    edit(
      t('world.step.edit'),
      (e, d) => {
        if (value === e.name) return;
        // Variables of this entity are written "Name.variable": keep expressions in step with the name.
        for (const v of listVariables(d).filter((x) => x.owner?.id === entity.id)) {
          const before = fullName(v, d);
          const after = fullName(v, { ...d, entities: { ...d.entities, [entity.id]: { ...e, name: value } } });
          renameEverywhere(d, before, after, v);
        }
        // есть(имя) and нанят(имя) in conditions name items and characters as the database does (0.8).
        if (typeof e.name === 'string' && value.trim()) {
          if (isA(schema, entity.type, 'item')) renameInCalls(d, ['has'], e.name, value);
          if (isA(schema, entity.type, 'character')) renameInCalls(d, ['hired'], e.name, value);
        }
        e.name = value;
      },
      'name',
    );
  const setValue = (fieldId: string, value: FieldValue) =>
    edit(
      t('world.step.edit'),
      (e) => {
        const values = (e.values && typeof e.values === 'object' ? e.values : {}) as JsonObject;
        e.values = { ...values, [fieldId]: value } as JsonObject;
      },
      `value:${fieldId}`,
    );

  const remove = () => {
    const uses = entityUses(store.getState(), entity.id).length;
    const go = () => {
      store.dispatch(t('world.step.delete'), (d) => deleteEntity(d, entity.id));
      onClose();
    };
    if (uses) {
      if (window.confirm(t('world.deleteUsed', { name: entity.name, count: uses }))) go();
      return;
    }
    // 1.0: its id written in conditions, effects and texts asks too.
    guardedDelete(store.getState(), [entity.id], { entities: new Set([entity.id]) }, go);
  };
  const shows = (section: CardSection) => cardShows(schema, entity, section);
  const change = (label: string, recipe: (d: ProjectData) => void) => !readOnly && store.dispatch(label, recipe);
  /** A block hidden on this card only, or on every card of the type. */
  const blockTools = (section: CardSection) =>
    readOnly ? undefined : (
      <ToolMenu
        label={t('world.block.menu', { name: t(SECTION_NAMES[section]) })}
        entries={[
          {
            id: 'card',
            label: t('world.block.hideHere'),
            icon: <EyeOff size={16} />,
            onSelect: () => change(t('world.step.card'), (d) => setCardSection(d, entity.id, section, false)),
          },
          {
            id: 'type',
            label: t('world.block.hideType', { type: typeLabel }),
            icon: <EyeOff size={16} />,
            onSelect: () =>
              change(t('world.step.card'), (d) => {
                setSection(d, entity.type, section, false);
                setCardSection(d, entity.id, section, null);
              }),
          },
        ]}
      />
    );
  /** The menu of one field: settings, off this card, or out of the type altogether. */
  const fieldTools = (f: EffectiveField) => {
    if (readOnly) return undefined;
    const owner: FieldOwner = f.from;
    const name = f.field.label || t('schema.untitledField');
    const where =
      f.from.kind === 'set'
        ? t('world.field.inSet', { name: schema.propertySets.find((x) => x.id === f.from.id)?.name ?? '' })
        : t('world.field.inType', { type: typeName(schema.types.find((x) => x.id === f.from.id)) });
    const entries: MenuEntry[] =
      f.from.kind === 'entity'
        ? [
            {
              id: 'settings',
              label: t('world.field.settings'),
              icon: <Settings2 size={16} />,
              onSelect: () => setSettings({ owner, field: f.field.id }),
            },
            {
              id: 'promote',
              label: t('world.field.promote', { type: typeLabel }),
              icon: <Layers size={16} />,
              onSelect: () => change(t('world.step.field'), (d) => promoteField(d, entity.id, f.field.id, entity.type)),
            },
            { id: 'sep', separator: true },
            {
              id: 'delete',
              label: t('world.field.delete'),
              icon: <Trash size={16} />,
              danger: true,
              onSelect: () => change(t('world.step.field'), (d) => removeField(d, owner, f.field.id)),
            },
          ]
        : [
            {
              id: 'settings',
              label: t('world.field.settingsShared', { where }),
              icon: <Settings2 size={16} />,
              onSelect: () => setSettings({ owner, field: f.field.id }),
            },
            {
              id: 'hide',
              label: t('world.field.hideHere'),
              icon: <EyeOff size={16} />,
              onSelect: () => change(t('world.step.card'), (d) => hideField(d, entity.id, f.field.id, true)),
            },
            { id: 'sep', separator: true },
            {
              id: 'delete',
              label: t('world.field.deleteShared', { where }),
              icon: <Trash size={16} />,
              danger: true,
              onSelect: () => {
                const filled = filledCount(store.getState(), f.field.id);
                const question = filled
                  ? t('world.field.deleteSharedUsed', { name, count: filled })
                  : t('world.field.deleteSharedConfirm', { name, where });
                if (!window.confirm(question)) return;
                change(t('schema.step.removeField'), (d) => removeField(d, owner, f.field.id));
              },
            },
          ];
    return <ToolMenu label={t('world.field.menu', { name })} entries={entries} />;
  };

  const entries: MenuEntry[] = [
    {
      id: 'field',
      label: t('world.field.add'),
      icon: <Plus size={16} />,
      disabled: readOnly,
      onSelect: () => setAdding(true),
    },
    {
      id: 'picture',
      label: shows('picture') ? t('world.block.hidePicture') : t('world.block.showPicture'),
      icon: shows('picture') ? <EyeOff size={16} /> : <Eye size={16} />,
      disabled: readOnly,
      onSelect: () =>
        change(t('world.step.card'), (d) =>
          setCardSection(
            d,
            entity.id,
            'picture',
            shows('picture') ? false : showsSection(schema, entity.type, 'picture') ? null : true,
          ),
        ),
    },
    { id: 'sep0', separator: true },
    {
      id: 'duplicate',
      label: t('world.duplicate'),
      icon: <Files size={16} />,
      disabled: readOnly,
      onSelect: () => {
        let id: string | null = null;
        store.dispatch(t('world.step.duplicate'), (d) => {
          id = duplicateEntity(d, entity.id, t('world.copyName', { name: entity.name }));
        });
        if (id) openEntity(id);
      },
    },
    {
      id: 'copy',
      label: t('world.copyFrom'),
      icon: <Copy size={16} />,
      disabled: readOnly,
      onSelect: () => setCopyFrom(true),
    },
    { id: 'sep', separator: true },
    {
      id: 'delete',
      label: t('world.delete'),
      icon: <Trash size={16} />,
      danger: true,
      disabled: readOnly,
      onSelect: remove,
    },
  ];

  // Fields grouped by where they come from: the type (and the types above it), a property set, or the card.
  const groups: { key: string; title: string; fields: EffectiveField[] }[] = [];
  for (const f of cardFields(schema, entity)) {
    const key = `${f.from.kind}:${f.from.id}`;
    let group = groups.find((g) => g.key === key);
    if (!group) {
      const title =
        f.from.kind === 'type'
          ? typeName(schema.types.find((x) => x.id === f.from.id))
          : f.from.kind === 'entity'
            ? t('world.ownFields')
            : (schema.propertySets.find((s) => s.id === f.from.id)?.name ?? '');
      groups.push((group = { key, title, fields: [] }));
    }
    group.fields.push(f);
  }
  // What this card does not show, to bring back with a click.
  const hiddenHere = new Set(hiddenFields(entity));
  const hiddenTypeFields = effectiveFields(schema, entity.type).filter((f) => hiddenHere.has(f.field.id));
  const hiddenBlocks = CARD_SECTIONS.filter((x) => !shows(x));

  return (
    <aside className="world-panel" aria-label={t('world.card')} data-entity-panel={entity.id}>
      <header className="world-panel-head">
        {shows('picture') && (
          <ImageField
            project={project}
            large
            value={entity.image}
            label={t('world.picture')}
            onChange={(image) => edit(t('world.step.image'), (e) => void (e.image = image))}
          />
        )}
        <div className="world-panel-title">
          <input
            className="input world-name"
            value={name.value}
            disabled={readOnly}
            aria-label={t('world.name')}
            onFocus={name.onFocus}
            onBlur={name.onBlur}
            onChange={(e) => {
              name.setValue(e.target.value);
              if (e.target.value.trim()) rename(e.target.value.trim());
            }}
          />
          <select
            className="input select"
            value={entity.type}
            disabled={readOnly}
            aria-label={t('world.type')}
            onChange={(e) => edit(t('world.step.type'), (x) => void (x.type = e.target.value))}
          >
            {typeTree(schema).map(({ type, depth }) => (
              <option key={type.id} value={type.id}>
                {' '.repeat(depth)}
                {typeName(type)}
              </option>
            ))}
          </select>
        </div>
        <div className="world-panel-tools">
          <IconButton
            size="sm"
            label={t('world.more')}
            icon={<MoreHorizontal size={16} />}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left - 160, y: r.bottom + 4 });
            }}
          />
          <IconButton size="sm" label={t('world.closeCard')} icon={<X size={16} />} onClick={onClose} />
        </div>
        {menu && <Menu entries={entries} x={menu.x} y={menu.y} label={t('world.more')} onClose={() => setMenu(null)} />}
      </header>
      <div className="world-panel-body">
        {shows('description') && (
          <div className="field">
            <div className="world-field-head">
              <label className="field-label" htmlFor={`desc-${entity.id}`}>
                {t('world.description')}
              </label>
              {blockTools('description')}
            </div>
            <MentionText
              project={project}
              id={`desc-${entity.id}`}
              className="world-long"
              label={t('world.description')}
              value={entity.description}
              self={{ kind: 'entity', id: entity.id, name: entity.name }}
              onChange={(text) => edit(t('world.step.edit'), (x) => void (x.description = text), 'description')}
            />
          </div>
        )}
        {groups.map((g) => (
          <Section key={g.key} title={g.title}>
            {g.fields.map((f) => (
              <FieldInput
                key={f.field.id}
                project={project}
                field={f.field}
                value={entity.values[f.field.id]}
                self={entity.id}
                owner={f.from}
                tools={fieldTools(f)}
                onChange={(v) => setValue(f.field.id, v)}
              />
            ))}
          </Section>
        ))}
        {groups.length === 0 && <p className="muted small">{t('world.noFields')}</p>}
        {!readOnly && (
          <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
            {t('world.field.add')}
          </Button>
        )}
        {shows('relations') && (
          <Relations project={project} entity={entity} schema={schema} tools={blockTools('relations')} />
        )}
        {(isA(schema, entity.type, 'character') || isA(schema, entity.type, 'item')) && (
          <GameBlock project={project} entity={entity} character={isA(schema, entity.type, 'character')} />
        )}
        {shows('variables') && <OwnedVariables project={project} entity={entity} tools={blockTools('variables')} />}
        {shows('uses') && <Uses project={project} id={entity.id} tools={blockTools('uses')} />}
        {(hiddenBlocks.length > 0 || hiddenTypeFields.length > 0) && (
          <section className="insp-section world-hidden" aria-label={t('world.hidden')}>
            <h3 className="insp-heading">{t('world.hidden')}</h3>
            <div className="imark-chips">
              {hiddenBlocks.map((x) => (
                <button
                  key={x}
                  type="button"
                  className="chip world-hidden-chip"
                  title={t('world.hidden.show')}
                  disabled={readOnly}
                  onClick={() =>
                    change(t('world.step.card'), (d) =>
                      setCardSection(d, entity.id, x, showsSection(schema, entity.type, x) ? null : true),
                    )
                  }
                >
                  <Eye size={12} aria-hidden="true" /> {t(SECTION_NAMES[x])}
                </button>
              ))}
              {hiddenTypeFields.map(({ field }) => (
                <button
                  key={field.id}
                  type="button"
                  className="chip world-hidden-chip"
                  title={t('world.hidden.show')}
                  disabled={readOnly}
                  onClick={() => change(t('world.step.card'), (d) => hideField(d, entity.id, field.id, false))}
                >
                  <Eye size={12} aria-hidden="true" /> {field.label || t('schema.untitledField')}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
      {adding && (
        <AddFieldDialog
          project={project}
          entity={entity}
          typeLabel={typeLabel}
          onAdded={(owner, field, needsSettings) => needsSettings && setSettings({ owner, field })}
          onClose={() => setAdding(false)}
        />
      )}
      {settings && (
        <FieldSettingsDialog project={project} {...settings} typeLabel={typeLabel} onClose={() => setSettings(null)} />
      )}
      {copyFrom && (
        <EntityPicker
          project={project}
          title={t('world.copyFrom')}
          exclude={entity.id}
          onPick={(from) => {
            let count = 0;
            store.dispatch(t('world.step.copyValues'), (d) => {
              count = copyValues(d, from, entity.id);
            });
            toast({ kind: 'success', text: t('world.copied', { count }) });
          }}
          onClose={() => setCopyFrom(false)}
        />
      )}
    </aside>
  );
}

// ---------- relations (F4-06) ----------

function Relations({
  project,
  entity,
  schema,
  tools,
}: {
  project: OpenProject;
  entity: WorldEntity;
  schema: TypesFile;
  tools?: ReactNode;
}) {
  const { store, readOnly } = project;
  const entities = useStore(store, (s) => s.entities);
  const views = relationsOf({ entities }, entity.id);
  const [to, setTo] = useState('');
  const [label, setLabel] = useState('');
  const [inverse, setInverse] = useState('');
  const [inverseTouched, setInverseTouched] = useState(false);
  const defaults = parsePairs(t('world.relation.pairs'));
  const known = [...new Set([...schema.relationLabels, ...defaults].map((p) => p.label))];
  const others = listEntities({ entities }).filter((e) => e.id !== entity.id);

  const add = () => {
    if (!to || !label.trim()) return;
    store.dispatch(t('world.step.relation'), (d) => {
      addRelation(d, entity.id, to, label, inverse || label);
      rememberPair(d, label, inverse || label);
    });
    setTo('');
    setLabel('');
    setInverse('');
    setInverseTouched(false);
  };
  const change = (v: RelationView, patch: { label?: string; inverse?: string; description?: string }, merge: string) =>
    store.dispatch(
      t('world.step.relation'),
      (d) => editRelation(d, { owner: v.owner, outgoing: v.outgoing, id: v.relation.id }, patch),
      { mergeKey: `relation:${v.relation.id}:${merge}` },
    );

  return (
    <Section title={t('world.relations')} tools={tools}>
      {views.length === 0 && <p className="muted small">{t('world.noRelations')}</p>}
      {views.map((v) => (
        <div key={v.relation.id} className="world-relation">
          <div className="world-relation-head">
            <input
              className="input world-relation-label"
              value={v.label}
              disabled={readOnly}
              aria-label={t('world.relation.label')}
              placeholder={t('world.relation.label')}
              onChange={(e) => change(v, { label: e.target.value }, v.outgoing ? 'label' : 'inverse')}
            />
            <ArrowRight size={14} aria-hidden="true" className="muted" />
            <EntityLink project={project} id={v.other} />
            {!readOnly && (
              <IconButton
                size="sm"
                label={t('world.relation.remove')}
                icon={<Trash size={14} />}
                onClick={() =>
                  store.dispatch(t('world.step.relation'), (d) => removeRelation(d, v.owner, v.relation.id))
                }
              />
            )}
          </div>
          <label className="world-relation-inverse small muted">
            {t('world.relation.inverse', { name: (entities[v.other]?.name as string | undefined) ?? '' })}
            <input
              className="input"
              value={v.inverse}
              disabled={readOnly}
              onChange={(e) => change(v, { inverse: e.target.value }, v.outgoing ? 'inverse' : 'label')}
            />
          </label>
          <textarea
            className="input world-relation-desc"
            rows={1}
            value={v.relation.description}
            disabled={readOnly}
            placeholder={t('world.relation.description')}
            aria-label={t('world.relation.description')}
            onChange={(e) => change(v, { description: e.target.value }, 'description')}
          />
        </div>
      ))}
      {!readOnly && others.length > 0 && (
        <div className="world-relation-add">
          <select
            className="input select"
            value={to}
            aria-label={t('world.relation.to')}
            onChange={(e) => setTo(e.target.value)}
          >
            <option value="">{t('world.relation.to')}</option>
            {others.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name || t('story.untitled')}
              </option>
            ))}
          </select>
          <input
            className="input"
            list={`labels-${entity.id}`}
            value={label}
            placeholder={t('world.relation.label')}
            aria-label={t('world.relation.label')}
            onChange={(e) => {
              setLabel(e.target.value);
              if (!inverseTouched) setInverse(inverseLabel(schema, defaults, e.target.value) ?? '');
            }}
          />
          <datalist id={`labels-${entity.id}`}>
            {known.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          <input
            className="input"
            list={`labels-${entity.id}`}
            value={inverse}
            placeholder={t('world.relation.inversePlaceholder')}
            aria-label={t('world.relation.inversePlaceholder')}
            onChange={(e) => {
              setInverse(e.target.value);
              setInverseTouched(true);
            }}
          />
          <Button size="sm" icon={<Plus size={14} />} disabled={!to || !label.trim()} onClick={add}>
            {t('world.relation.add')}
          </Button>
          <p className="muted small world-relation-hint">{t('world.relation.anyHint')}</p>
        </div>
      )}
    </Section>
  );
}

// ---------- variables of the entity (F4-10) ----------

/**
 * What the card says to the game (0.8): the name in the game; for a character also the bubble, the voice
 * with its pitch and the faces drawn for them, from the game's palette.
 */
function GameBlock({ project, entity, character }: { project: OpenProject; entity: WorldEntity; character: boolean }) {
  const { store, readOnly } = project;
  const { palette } = useGameFiles(project.dir);
  const edit = useEntityEdit(project, entity.id);
  const game = entityGame(entity);
  const set = (patch: Partial<EntityGame>, merge: string) =>
    edit(t('world.step.edit'), (e) => setEntityGame(e, patch), `game:${merge}`);
  const gameSpeaker = paletteSpeaker(palette, game.key);
  const toggleFace = (id: string, on: boolean) =>
    set({ faces: on ? [...game.faces, id] : game.faces.filter((f) => f !== id) }, 'faces');
  return (
    <Section title={t('game.title')}>
      <GameKeyField
        value={game.key}
        title={entity.name}
        among="entities"
        id={entity.id}
        data={() => store.getState()}
        disabled={readOnly}
        onChange={(key) => set({ key }, 'key')}
      />
      {character && (
        <>
          <div className="world-game-row">
            <label className="number-blank">
              <span className="small muted">{t('game.bubble')}</span>
              <PaletteInput
                palette={palette}
                list="bubbles"
                value={game.bubble}
                label={t('game.bubble')}
                disabled={readOnly}
                onChange={(bubble) => set({ bubble }, 'bubble')}
              />
            </label>
            <label className="number-blank">
              <span className="small muted">{t('game.voice')}</span>
              <PaletteInput
                palette={palette}
                list="voices"
                value={game.voice}
                label={t('game.voice')}
                disabled={readOnly}
                onChange={(voice) => set({ voice }, 'voice')}
              />
            </label>
            <SoundButton
              sound={palette.voices.find((v) => v.id === game.voice)?.sound}
              label={paletteName(palette, 'voices', game.voice)}
            />
            <NumberBlank
              label={t('game.pitch')}
              value={game.pitch ?? undefined}
              min={0.1}
              step={0.05}
              placeholder="1"
              disabled={readOnly}
              onChange={(pitch) => set({ pitch: pitch ?? null }, 'pitch')}
            />
          </div>
          <div className="field">
            <span className="field-label">{t('game.faces')}</span>
            {/* The game knows this character (0.8.1): its faces are the game's, shown as they are drawn. */}
            {gameSpeaker ? (
              <div className="world-game-faces" aria-label={t('game.facesFromGame')}>
                {faceItems(palette, store.getState().entities, entity.id).items.map((f) => (
                  <span key={f.id} className="chip world-game-face">
                    {f.icon}
                    <span>{f.name}</span>
                  </span>
                ))}
                {gameSpeaker.faces.length === 0 && <span className="muted small">{t('line.noFaces')}</span>}
              </div>
            ) : palette.faces.length > 0 ? (
              <div className="world-game-faces">
                {palette.faces.map((f) => (
                  <label key={f.id} className="chip world-game-face" title={f.hint}>
                    <input
                      type="checkbox"
                      checked={game.faces.includes(f.id)}
                      disabled={readOnly}
                      onChange={(e) => toggleFace(f.id, e.target.checked)}
                    />
                    <span>{f.name}</span>
                  </label>
                ))}
                {game.faces
                  .filter((id) => !palette.faces.some((f) => f.id === id))
                  .map((id) => (
                    <label
                      key={id}
                      className="chip world-game-face text-warning"
                      title={t('palette.unknownValue', { id })}
                    >
                      <input type="checkbox" checked disabled={readOnly} onChange={() => toggleFace(id, false)} />
                      <span>{id}</span>
                    </label>
                  ))}
              </div>
            ) : (
              <input
                className="input"
                value={game.faces.join(', ')}
                disabled={readOnly}
                spellCheck={false}
                placeholder={t('game.facesPlaceholder')}
                aria-label={t('game.faces')}
                onChange={(e) =>
                  set(
                    {
                      faces: [
                        ...new Set(
                          e.target.value
                            .split(',')
                            .map((x) => x.trim())
                            .filter(Boolean),
                        ),
                      ],
                    },
                    'faces',
                  )
                }
              />
            )}
            <div className="field-hint">{t(gameSpeaker ? 'game.facesFromGameHint' : 'game.facesHint')}</div>
          </div>
        </>
      )}
    </Section>
  );
}

function OwnedVariables({ project, entity, tools }: { project: OpenProject; entity: WorldEntity; tools?: ReactNode }) {
  const { store, readOnly } = project;
  const data = useStore(store, (s) => s);
  const owned = listVariables(data).filter((v) => v.owner?.id === entity.id);
  const [name, setName] = useState('');
  const [type, setType] = useState<VarType>('int');
  const owner = { kind: 'entity' as const, id: entity.id };
  const problem = name.trim() ? nameProblem(data, name, 'project', owner) : null;
  const create = () => {
    if (!name.trim() || problem) return;
    const v = { ...newVariable(name, type), owner };
    store.dispatch(t('var.step.create'), (d) => {
      const file = d.variables as { variables?: unknown[] };
      (file.variables ??= []).push(v);
    });
    setName('');
  };
  return (
    <Section title={t('world.variables')} tools={tools}>
      {owned.length === 0 && <p className="muted small">{t('world.noVariables')}</p>}
      {owned.map((v) => (
        <div key={v.id} className="world-var">
          <button
            type="button"
            className="entity-link"
            title={t('world.openVariable')}
            onClick={() => openVariables(v.id)}
          >
            <VariableIcon size={13} aria-hidden="true" /> {fullName(v, data)}
          </button>
          <span className="muted small">{t(VAR_TYPE_NAMES[v.type])}</span>
          <ValueInput
            variable={v}
            value={v.initial}
            entities={data.entities}
            disabled={readOnly}
            label={t('var.initial')}
            onChange={(initial) =>
              store.dispatch(t('var.step.edit'), (d) => changeVariable(d, v.id, { initial }), {
                mergeKey: `var:${v.id}:initial`,
              })
            }
          />
        </div>
      ))}
      {!readOnly && (
        <div className="world-var-add">
          <input
            className="input"
            value={name}
            placeholder={t('world.variableName')}
            aria-label={t('world.variableName')}
            aria-invalid={problem ? true : undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
          <select
            className="input select"
            value={type}
            aria-label={t('var.type')}
            onChange={(e) => setType(e.target.value as VarType)}
          >
            {VAR_TYPES.map((x) => (
              <option key={x} value={x}>
                {t(VAR_TYPE_NAMES[x])}
              </option>
            ))}
          </select>
          <Button size="sm" icon={<Plus size={14} />} disabled={!name.trim() || !!problem} onClick={create}>
            {t('world.addVariable')}
          </Button>
        </div>
      )}
      {problem && (
        <p className="small text-warning">{t(problem === 'taken' ? 'var.name.taken' : 'var.name.invalid')}</p>
      )}
    </Section>
  );
}

// ---------- where used (F4-09) ----------

function usageText(u: EntityUse): string {
  switch (u.kind) {
    case 'node':
      return t('world.use.node', { title: u.title || t('story.untitled') });
    case 'speaker':
      return t('world.use.speaker', { title: u.title || t('story.untitled'), count: u.count });
    case 'variable':
      return t('world.use.variable', { name: u.name });
    case 'value':
      return t('world.use.value', { name: u.name });
    case 'field':
      return t('world.use.field', { name: u.name || t('story.untitled'), field: u.field });
    case 'doc':
      return t('world.use.doc', { name: u.name, count: u.count });
    case 'task':
      return t('world.use.task', { name: u.name || t('story.untitled'), board: u.board });
  }
}

function Uses({ project, id, tools }: { project: OpenProject; id: string; tools?: ReactNode }) {
  const data = useStore(project.store, (s) => s);
  const uses = entityUses(data, id);
  const go = (u: EntityUse) => {
    if (u.kind === 'node' || u.kind === 'speaker') revealInStory({ graph: u.graph, node: u.node, highlight: [u.node] });
    else if (u.kind === 'variable' || u.kind === 'value') openVariables(u.variable);
    else if (u.kind === 'doc') openDocument(u.doc);
    else if (u.kind === 'task') openTask(u.task);
    else openEntity(u.entity);
  };
  return (
    <Section title={t('world.uses')} tools={tools}>
      {uses.length === 0 && <p className="muted small">{t('world.notUsed')}</p>}
      {uses.map((u, i) => (
        <button key={i} type="button" className="var-use world-use" onClick={() => go(u)}>
          <span className="var-use-what">{usageText(u)}</span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      ))}
    </Section>
  );
}

// ---------- fields made and set up from the card (0.5) ----------

const KINDS_WITH_SETTINGS: readonly FieldKind[] = ['enum', 'table', 'ref', 'refList'];

/** "Add a field": to this card only, or to every card of its type. */
function AddFieldDialog({
  project,
  entity,
  typeLabel,
  onAdded,
  onClose,
}: {
  project: OpenProject;
  entity: WorldEntity;
  typeLabel: string;
  onAdded: (owner: FieldOwner, field: string, needsSettings: boolean) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [scope, setScope] = useState<'entity' | 'type'>('entity');
  const add = () => {
    const field = newField(kind, name.trim() || t(FIELD_KIND_NAMES[kind]));
    const owner: FieldOwner =
      scope === 'entity' ? { kind: 'entity', id: entity.id } : { kind: 'type', id: entity.type };
    project.store.dispatch(t('world.step.field'), (d) => {
      // A tags field comes with a catalog of its own, so tags can be put at once.
      if (kind === 'tags') field.catalog = addCatalog(d, field.label);
      addField(d, owner, field);
    });
    onClose();
    onAdded(owner, field.id, KINDS_WITH_SETTINGS.includes(kind));
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={t('world.field.newTitle')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={add}>
            {t('world.field.create')}
          </Button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="new-field-name">
          {t('schema.fieldLabel')}
        </label>
        <input
          id="new-field-name"
          className="input"
          autoFocus
          value={name}
          placeholder={t(FIELD_KIND_NAMES[kind])}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="new-field-kind">
          {t('schema.fieldKind')}
        </label>
        <select
          id="new-field-kind"
          className="input select"
          value={kind}
          onChange={(e) => setKind(e.target.value as FieldKind)}
        >
          {FIELD_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(FIELD_KIND_NAMES[k])}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="world-scope">
        <legend className="field-label">{t('world.field.scope')}</legend>
        <label className="radio">
          <input type="radio" name="scope" checked={scope === 'entity'} onChange={() => setScope('entity')} />
          {t('world.field.scopeCard', { name: entity.name || t('story.untitled') })}
        </label>
        <label className="radio">
          <input type="radio" name="scope" checked={scope === 'type'} onChange={() => setScope('type')} />
          {t('world.field.scopeType', { type: typeLabel })}
        </label>
      </fieldset>
    </Dialog>
  );
}

/** A field's settings from the card: of this card only, or shared by the type (or property set). */
function FieldSettingsDialog({
  project,
  owner,
  field: id,
  typeLabel,
  onClose,
}: {
  project: OpenProject;
  owner: FieldOwner;
  field: string;
  typeLabel: string;
  onClose: () => void;
}) {
  const { store, readOnly } = project;
  const data = useStore(store, (s) => s);
  const schema = typesFile(data);
  const field =
    owner.kind === 'entity'
      ? ownFields(data.entities[owner.id] ?? {}).find((f) => f.id === id)
      : (effectiveFields(schema, owner.kind === 'type' ? owner.id : '').find((f) => f.field.id === id)?.field ??
        schema.propertySets.find((x) => x.id === owner.id)?.fields.find((f) => f.id === id));
  if (!field) return null;
  const note =
    owner.kind === 'entity'
      ? t('world.field.noteCard')
      : owner.kind === 'set'
        ? t('world.field.noteSet', { name: schema.propertySets.find((x) => x.id === owner.id)?.name ?? '' })
        : t('world.field.noteType', {
            type: typeName(schema.types.find((x) => x.id === owner.id)) || typeLabel,
          });
  return (
    <Dialog open onClose={onClose} size="sm" title={t('world.field.settingsTitle', { name: field.label })}>
      <p className="muted small">{note}</p>
      <FieldEditor
        field={field}
        schema={schema}
        readOnly={readOnly}
        onPatch={(patch, merge) =>
          store.dispatch(t('schema.step.field'), (d) => updateField(d, owner, id, patch), {
            mergeKey: `field:${id}:${merge}`,
          })
        }
        onNewCatalog={() =>
          store.dispatch(t('schema.step.catalog'), (d) => {
            const catalog = addCatalog(d, field.label || t('schema.newCatalog'));
            updateField(d, owner, id, { catalog });
          })
        }
      />
    </Dialog>
  );
}

// ---------- picking another entity ----------

export function EntityPicker({
  project,
  title,
  exclude,
  onPick,
  onClose,
}: {
  project: OpenProject;
  title: string;
  exclude?: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const entities = useStore(project.store, (s) => s.entities);
  const types = useStore(project.store, (s) => s.types);
  const schema = typesFile({ types });
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const list = listEntities({ entities }).filter((e) => e.id !== exclude && (!q || e.name.toLowerCase().includes(q)));
  return (
    <Dialog open onClose={onClose} title={title}>
      <input
        className="input asset-picker-search"
        autoFocus
        value={query}
        placeholder={t('world.search')}
        aria-label={t('world.search')}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="node-picker" role="listbox" aria-label={title}>
        {list.map((e) => (
          <button
            key={e.id}
            type="button"
            role="option"
            aria-selected="false"
            className="node-picker-item"
            onClick={() => {
              onPick(e.id);
              onClose();
            }}
          >
            <span>{e.name || t('story.untitled')}</span>
            <span className="muted small">{typeName(schema.types.find((x) => x.id === e.type))}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

export const entityOf = (data: ProjectData, id: string | null) => (id ? asEntity(data.entities[id]) : null);
