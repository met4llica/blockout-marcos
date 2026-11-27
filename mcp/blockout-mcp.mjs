#!/usr/bin/env node
// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * Blockout MCP server — zero-dependency Node >=18 stdio bridge.
 *
 * Speaks the MCP stdio transport: newline-delimited JSON-RPC 2.0 on
 * stdin/stdout (NOT Content-Length framed). Each tools/call is forwarded to
 * the running app's HTTP control server, discovered via
 * Blockout's platform config directory (random localhost port + bearer token).
 *
 * Uses only node built-ins + global fetch — run directly with `node`.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

function configDir() {
  if (process.env.BLOCKOUT_CONFIG_DIR?.trim()) return process.env.BLOCKOUT_CONFIG_DIR.trim()
  if (process.platform === 'win32') {
    const namespace = process.env.BLOCKOUT_CONFIG_NAMESPACE || 'blockout'
    const segments = namespace.split(/[\\/]+/).filter((part) => part && part !== '.' && part !== '..')
    return join(
      process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
      ...(segments.length > 0 ? segments : ['blockout'])
    )
  }
  return join(homedir(), '.config', 'blockout')
}

const DISCOVERY_FILES = process.env.BLOCKOUT_CONFIG_DIR?.trim()
  ? [join(configDir(), 'control.json')]
  : [...new Set([
      join(configDir(), 'control.json'),
      // Legacy descriptor location; descriptors without protocolVersion remain valid.
      join(homedir(), '.config', 'blockout', 'control.json')
    ])]
const PROTOCOL_VERSION = '2024-11-05'

/* --------------------------------- tools -------------------------------- */

const number = { type: 'number' }
const string = { type: 'string' }
const nullableString = { type: ['string', 'null'] }
const boolean = { type: 'boolean' }
const timedCues = { type: 'array', items: {
  type: 'object', properties: { start: number, end: number, text: string },
  required: ['start', 'end', 'text'], additionalProperties: false
} }
const markPatch = { x: number, y: number, z: number, time: number, hold: { type: 'number', minimum: 0 } }
const editTool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }
})

// Each tool name maps to a control action of the SAME name; the tool's input
// object is passed through verbatim as that action's params.
const TOOLS = [
  ...['create_project', 'open_project'].map((name) => ({
    name,
    description: name === 'create_project' ? 'Create and save a new project at an absolute .blockout folder path.' : 'Open the saved project.json at an absolute project folder path.',
    inputSchema: { type: 'object', properties: {
      path: { type: 'string' },
      ...(name === 'create_project' ? { name: { type: 'string' } } : {}),
      discardUnsaved: { type: 'boolean', default: false }
    }, required: ['path'], additionalProperties: false }
  })),
  { name: 'save_project', description: 'Save the current project.json.', inputSchema: { type: 'object', additionalProperties: false } },
  editTool('undo', 'Undo the last project edit.'),
  editTool('update_actor_mark', 'Patch a mark in the active blocking take (shared by its coverage shots). Angles are degrees, joint offsets radians. Null clears optional heading, joints, acting, propsInHand, visible, or attachment.', {
    entityId: string, markId: string, ...markPatch, gait: string,
    arriveHeadingDeg: { type: ['number', 'null'] }, attachTo: nullableString,
    acting: nullableString, propsInHand: nullableString,
    visible: { type: ['boolean', 'null'] },
    joints: { type: ['object', 'null'], additionalProperties: number }
  }, ['entityId', 'markId']),
  editTool('delete_actor_mark', 'Remove an actor mark by its stable ID.', { entityId: string, markId: string }, ['entityId', 'markId']),
  editTool('update_camera_mark', 'Patch a mark on the active camera. Angles are degrees. Aim lock, if active, overrides pan and tilt.', {
    markId: string, ...markPatch, panDeg: number, tiltDeg: number, rollDeg: number, focalLength: number
  }, ['markId']),
  editTool('delete_camera_mark', 'Remove a mark from the active camera by its stable ID.', { markId: string }, ['markId']),
  editTool('import_continuity_reference', 'Copy a local image into the project and append it to a card. Supply cardId for an existing card or role to create one. Assigns the card to the active shot by default.', {
    sourcePath: string, cardId: string, role: { enum: ['identity', 'wardrobe', 'location', 'props', 'lighting', 'firstFrame', 'lastFrame'] },
    entityId: string, notes: string, assign: boolean
  }, ['sourcePath']),
  editTool('assign_continuity', 'Assign or unassign an existing scene continuity card on the active shot.', {
    cardId: string, assigned: boolean
  }, ['cardId']),
  editTool('set_reel', 'Patch the scene or shot reel layer. Cue times are seconds relative to the scope and are clipped to the output at export. A supplied list replaces that list.', {
    scope: { enum: ['scene', 'shot'] }, hook: string, texts: timedCues, voice: timedCues, music: string, ambience: string
  }),
  editTool('import_variant', 'Copy a local generated clip into the project for the active shot and select it by default.', {
    sourcePath: string, name: string, select: boolean
  }, ['sourcePath']),
  editTool('select_variant', 'Select an imported variant by ID or clear the selection with null.', { variantId: nullableString }, ['variantId']),
  editTool('set_splice_notes', 'Set notes for the cut entering the active shot.', { notes: string }, ['notes']),
  { name: 'list_shots', description: 'List shots in scene order with stable IDs and the active shot ID.', inputSchema: { type: 'object', additionalProperties: false } },
  { name: 'select_shot', description: 'Select a shot by ID and reset its playhead.', inputSchema: {
    type: 'object', properties: { shotId: { type: 'string' } }, required: ['shotId'], additionalProperties: false
  } },
  { name: 'reorder_shots', description: 'Set scene order with a complete permutation of shot IDs.', inputSchema: {
    type: 'object', properties: { shotIds: { type: 'array', items: { type: 'string' }, uniqueItems: true } }, required: ['shotIds'], additionalProperties: false
  } },
  ...['export_shot', 'export_scene'].map((name) => ({
    name,
    description: name === 'export_scene'
      ? 'Validate every shot before exporting the ordered scene, montage, reel brief and variant review. Requires clean pass and matching aspect/fps. Check result.preflight for diagnostics.'
      : 'Validate the profile, project references and prompt before exporting the active shot. Check result.preflight for diagnostics.',
    inputSchema: { type: 'object', properties: {
      jobId: { type: 'string', description: 'Optional caller-supplied ID for idempotent retries. Omit to generate an ID.' },
      wait: { type: 'boolean', default: false, description: 'Wait for the terminal result instead of returning the job immediately.' },
      profileId: { type: 'string', default: 'seedance-2.5-marcos' },
      resolution: { type: 'string', enum: ['auto', '720p', '1080p'] },
      passes: { type: 'object', properties: { clean: { type: 'boolean' }, depth: { type: 'boolean' }, normal: { type: 'boolean' } }, additionalProperties: false }
    }, additionalProperties: false }
  })),
  ...['export_status', 'export_cancel'].map((name) => ({
    name,
    description: name === 'export_status' ? 'Read export progress or the terminal result by jobId.' : 'Request cancellation of an export job by jobId.',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false }
  })),
  { name: 'list_export_jobs', description: 'List recoverable export jobs for this running Blockout session.', inputSchema: { type: 'object', additionalProperties: false } },
  {
    name: 'get_state',
    description:
      'Call FIRST. Returns project, scene, and shot state including entity and mark IDs, continuity cards, reel layers and variants. Coordinates are in meters, +X is right, -Z is forward; heading 0 faces -Z; rotationDeg is clockwise seen from above.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'list_assets',
    description:
      'List the placeable asset catalog (people, animals, vehicles, furniture, environment kits, primitives). Use an assetId from here with add_entity. Optionally filter by category.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Optional category filter, e.g. "people", "vehicles", "environment".'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'add_entity',
    description:
      'Place a new entity on the ground. x/z in meters (+X right, -Z away); rotationDeg is clockwise from above with 0 facing -Z. Returns the new entity id.',
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'string', description: 'An id from list_assets, e.g. "person.man".' },
        x: { type: 'number', description: 'X position in meters (+X right).' },
        z: { type: 'number', description: 'Z position in meters (-Z forward/away).' },
        label: { type: 'string', description: 'Optional short uppercase label, e.g. "HERO".' },
        rotationDeg: { type: 'number', description: 'Optional heading in degrees, clockwise from above; 0 faces -Z.' },
        scale: { type: 'number', exclusiveMinimum: 0, description: 'Optional uniform scale multiplier (default 1).' },
        forwardAxis: { type: 'string', enum: ['-Z', '+Z'], description: 'Optional model forward axis ("-Z" default; "+Z" rotates 180° around Y).' },
        acting: { type: 'string', description: 'Optional short performance note, e.g. "confident pace, subtle smile".' },
        propsInHand: { type: 'string', description: 'Optional held prop note, e.g. "holding a fan of bills in right hand".' },
        footLock: { type: 'boolean', description: 'Optional deterministic stance IK for imported skeletons (default false).' },
        excludeFromExport: { type: 'boolean', description: 'Optional: hide this entity from exported videos, stills, GLB and prompts (staging aid only).' }
      },
      required: ['assetId', 'x', 'z'],
      additionalProperties: false
    }
  },
  {
    name: 'import_model',
    description: 'Import a local GLB, glTF or self-contained FBX into the current project. Returns the entity ID and clip names.',
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: { type: 'string', description: 'Absolute path to the model file.' },
        x: { type: 'number', description: 'X position in meters (default 0).' },
        z: { type: 'number', description: 'Z position in meters (default 0).' },
        label: { type: 'string', description: 'Optional uppercase subject label for prompts/framing, e.g. "KNIGHT".' },
        rotationDeg: { type: 'number', description: 'Optional heading in degrees, clockwise from above; 0 faces -Z.' },
        scale: { type: 'number', exclusiveMinimum: 0, description: 'Optional uniform scale multiplier (default 1; e.g. 0.01 for cm FBX).' },
        forwardAxis: { type: 'string', enum: ['-Z', '+Z'], description: 'Optional authored forward axis ("-Z" default; "+Z" for Mixamo/Quaternius rigs facing +Z).' },
        acting: { type: 'string', description: 'Optional short performance note.' },
        propsInHand: { type: 'string', description: 'Optional held prop note.' },
        footLock: { type: 'boolean', description: 'Optional deterministic stance IK for imported skeletons (default false).' },
        excludeFromExport: { type: 'boolean', description: 'Optional: hide this model from exported videos, stills, GLB and prompts (staging aid only).' },
        animationClip: { type: 'string', description: 'Clip name. Default is the first clip.' },
        animationOffset: { type: 'number', description: 'Start offset in clip seconds (default 0).' },
        animationSpeed: { type: 'number', minimum: 0, description: 'Playback rate (default 1). Zero freezes the clip.' }
      },
      required: ['sourcePath'],
      additionalProperties: false
    }
  },
  {
    name: 'set_model_animation',
    description: 'Change clip, offset or playback rate on an imported model. Omitted settings keep their current values.',
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string', description: 'Model entity ID from import_model or get_state.' },
        animationClip: { type: 'string', description: 'Clip name from get_state. Empty selects the first clip.' },
        animationOffset: { type: 'number', description: 'Start offset in clip seconds.' },
        animationSpeed: { type: 'number', minimum: 0, description: 'Playback rate. Zero freezes the clip.' }
      },
      required: ['entityId'],
      additionalProperties: false
    }
  },
  {
    name: 'move_entity',
    description: 'Reposition or update an existing entity. Omitted fields are left unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string', description: 'Entity id from get_state.' },
        x: { type: 'number', description: 'Optional X in meters (+X right).' },
        z: { type: 'number', description: 'Optional Z in meters (-Z away).' },
        y: { type: 'number', description: 'Optional height in meters above ground.' },
        rotationDeg: { type: 'number', description: 'Optional heading, clockwise from above; 0 faces -Z.' },
        scale: { type: 'number', exclusiveMinimum: 0, description: 'Optional uniform scale multiplier (> 0).' },
        forwardAxis: { type: ['string', 'null'], enum: ['-Z', '+Z', null], description: 'Optional authored forward axis ("+Z" rotates mesh 180°; "-Z" or null resets).' },
        acting: { type: ['string', 'null'], description: 'Optional performance note; null clears.' },
        propsInHand: { type: ['string', 'null'], description: 'Optional held prop note; null clears.' },
        footLock: { type: 'boolean', description: 'Optional deterministic stance IK for imported skeletons (default false).' },
        excludeFromExport: { type: ['boolean', 'null'], description: 'Optional: true hides from exports and prompts; false or null restores.' }
      },
      required: ['entityId'],
      additionalProperties: false
    }
  },
  {
    name: 'delete_entity',
    description: 'Remove an entity from the scene.',
    inputSchema: {
      type: 'object',
      properties: { entityId: { type: 'string', description: 'Entity id from get_state.' } },
      required: ['entityId'],
      additionalProperties: false
    }
  },
  {
    name: 'add_actor_mark',
    description:
      'Drop a timeline mark for an actor entity: at time t (seconds) the actor is at x,z. Chain marks to choreograph a walk. gait sets the movement style between marks.',
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string', description: 'The actor entity id.' },
        x: { type: 'number', description: 'X in meters (+X right).' },
        z: { type: 'number', description: 'Z in meters (-Z away).' },
        time: { type: 'number', description: 'Time of the mark in seconds.' },
        y: { type: 'number', description: 'Height in meters.' },
        arriveHeadingDeg: { type: 'number', description: 'Heading on arrival, in degrees.' },
        joints: { type: 'object', additionalProperties: { type: 'number' }, description: 'Joint offsets in radians, including headY for gaze.' },
        attachTo: { type: 'string', description: 'Optional entity ID to ride after arriving.' },
        acting: { type: 'string', description: 'Optional beat-specific performance note.' },
        propsInHand: { type: 'string', description: 'Optional beat-specific held prop note.' },
        visible: { type: 'boolean', description: 'Set false to hide the actor from this mark onward (vanish without fake travel); true to reappear.' },
        gait: {
          type: 'string',
          description: 'Movement style approaching this mark.'
        }
      },
      required: ['entityId', 'x', 'z', 'time'],
      additionalProperties: false
    }
  },
  {
    name: 'add_camera_mark',
    description:
      'Drop a camera mark at time t: camera at x,y,z (meters, y is height) looking with panDeg (clockwise from above, 0 faces -Z) and tiltDeg (positive looks up, negative down). focalLength in mm on Super 35 (24 wide, 35 normal, 50-85 tight).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Camera X in meters (+X right).' },
        y: { type: 'number', description: 'Camera height in meters above ground.' },
        z: { type: 'number', description: 'Camera Z in meters (-Z away).' },
        panDeg: { type: 'number', description: 'Pan in degrees, clockwise from above; 0 faces -Z.' },
        tiltDeg: { type: 'number', description: 'Tilt in degrees; positive up, negative down.' },
        time: { type: 'number', description: 'Time of the mark in seconds.' },
        focalLength: { type: 'number', description: 'Optional focal length in mm (Super 35).' }
      },
      required: ['x', 'y', 'z', 'panDeg', 'tiltDeg', 'time'],
      additionalProperties: false
    }
  },
  {
    name: 'clear_camera_marks',
    description: 'Remove all camera marks from the active shot (keeps actor marks).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  editTool('add_vfx_cue', 'Add a deterministic 480p-legible impact cue on @Video1 and sync it in Physics and contact: flash (3-4 frame white->yellow->orange >=60px at 270px width), smoke (dense dark ragged wind-sheared plume from exact impact point), or cameraJolt (damped camera kick).', {
    kind: { type: 'string', enum: ['flash', 'smoke', 'cameraJolt'] },
    time: number,
    x: number,
    y: number,
    z: number,
    duration: number,
    intensity: number,
    seed: number,
    windX: number,
    windZ: number,
    label: string
  }, ['kind', 'time']),
  editTool('clear_vfx_cues', 'Remove one VFX cue by cueId or clear all VFX cues on the active shot.', {
    cueId: string
  }),
  {
    name: 'set_shot',
    description: 'Update the active shot settings. Omitted fields are unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Shot name.' },
        duration: { type: 'number', description: 'Shot duration in seconds.' },
        references: { type: 'string', description: 'Editable @Image reference assignments saved on the shot.' },
        sound: { type: 'string', description: 'Sound instructions saved on the shot.' },
        exclusions: { type: 'string', description: 'Text after No, saved on the shot.' },
        scene: { type: 'string', description: 'Location and lighting text for the Scene block of the prompt (replaces the light read from the 3D scene).' },
        aspect: { type: 'string', enum: ['16:9', '9:16', '2.39:1', '4:3', '1:1'] },
        fps: { type: 'number', enum: [24, 25, 30] },
        lighting: { type: 'string', enum: ['day', 'goldenHour', 'night', 'interiorWarm', 'interiorCool', 'club', 'middaySky', 'goldenHourSky', 'blueHourSky'], description: 'Shot-local lighting preset.' },
        rig: { type: 'string', enum: ['sticks', 'dolly', 'steadicam', 'handheld', 'crane', 'drone', 'carMount'], description: 'Camera rig motion profile.' },
        rigIntensity: { type: 'number', minimum: 0, maximum: 1, description: 'Rig drift/shake intensity (0..1).' },
        sensorId: { type: 'string', enum: ['super16', 'super35', 'fullFrame', 'imax65'], description: 'Camera sensor format.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'new_shot',
    description: 'Create a shot with shared blocking or continue independently from the active shot’s last exported frame.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, mode: { type: 'string', enum: ['shared', 'continuation'], default: 'shared' } },
      additionalProperties: false
    }
  },
  {
    name: 'apply_framing',
    description:
      'Auto-frame the camera using a preset relative to the labelled subjects: shot sizes EWS/WS/FS/MS/MCU/CU/ECU keep the current angle (close-ups face the subject), or 2S (two-shot), OTS (over-the-shoulder), REV (reverse), TOP (top-down), LOW (low angle), DUTCH (canted).',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['EWS', 'WS', 'FS', 'MS', 'MCU', 'CU', 'ECU', '2S', 'OTS', 'REV', 'TOP', 'LOW', 'DUTCH'],
          description: 'Framing preset.'
        }
      },
      required: ['kind'],
      additionalProperties: false
    }
  },
  {
    name: 'list_action_presets',
    description:
      'List motion-path presets for non-character performers: plane takeoff/landing/flyby, helicopter orbit, bird swoop, car chase moves, falling debris, thrown objects. Call before apply_action_preset.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'apply_action_preset',
    description:
      "Lay a full motion path (with altitude) on an entity from its current pose: plane-takeoff, heli-orbit, car-chase-weave, debris-fall… Replaces the entity's existing marks.",
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string', description: 'Entity id from get_state.' },
        presetId: { type: 'string', description: 'Preset id from list_action_presets.' }
      },
      required: ['entityId', 'presetId'],
      additionalProperties: false
    }
  },
  {
    name: 'list_sequence_styles',
    description: 'List the styles available per sequence type for spawn_sequence (dance styles, fight formats, chase modes).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'spawn_sequence',
    description:
      'Stage a whole choreographed crowd in one call: N dancers performing together, a paired brawl or mob fight, a foot chase, or a car chase. Creates the performers AND their choreography. Position with x/z/headingDeg (heading 0 faces -Z).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['dance', 'fight', 'footChase', 'carChase'] },
        count: { type: 'number', description: 'Number of performers (2-60).' },
        style: { type: 'string', description: 'Style id from list_sequence_styles (e.g. a dance preset id, "paired", "weaving").' },
        x: { type: 'number', description: 'Stage center X in meters (default 0).' },
        z: { type: 'number', description: 'Stage center Z in meters (default 0).' },
        headingDeg: { type: 'number', description: 'Facing/travel direction in degrees (default 0).' }
      },
      required: ['type', 'count'],
      additionalProperties: false
    }
  },
  {
    name: 'list_choreography_options',
    description:
      'Discover the choreography vocabulary before spawn_choreography / choreograph_entities: the kinds (dance/fight/chase), the styles per kind, the dance formations, and the endings per kind.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'spawn_choreography',
    description:
      'Stage a full choreography routine — a dance number, a paired or one-vs-many fight, or a foot chase — spawning fresh performers AND their per-beat blocking in one call. Reads as real staged choreography: dances hit on the count and change formation, fights are paired attack→reaction exchanges that stay in range, chases run a serpentine path with near-misses. Position with x/z and headingDeg (heading 0 faces -Z). Call list_choreography_options for the vocabulary.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['dance', 'fight', 'chase'], description: 'Routine type.' },
        performers: { type: 'number', description: 'Number of performers (dance 1-40, fight 2-8, chase 2-6; clamped per kind).' },
        durationS: { type: 'number', description: 'Seconds to fill (defaults to the active shot duration).' },
        style: { type: 'string', description: 'Style id from list_choreography_options (dance: hiphop/party/latin/robot/mixed; fight: brawl/martial-arts/sparring).' },
        bpm: { type: 'number', description: 'Dance tempo in beats/min (default 116).' },
        formation: {
          type: 'string',
          enum: ['line', 'twoRows', 'vShape', 'circle', 'diamond'],
          description: 'Dance starting formation.'
        },
        canon: { type: 'boolean', description: 'Dance: stagger performers into a wave (canon).' },
        mirror: { type: 'boolean', description: 'Dance: mirror odd performers (fight: mirror stances).' },
        formationChange: { type: 'boolean', description: 'Dance: walk to a fresh formation between phrases.' },
        ending: { type: 'string', description: 'Fight: finish | sparring. Chase: caught | escape.' },
        seed: { type: 'number', description: 'Optional PRNG seed for repeatable results (randomized if omitted).' },
        x: { type: 'number', description: 'Stage center X in meters (default 0).' },
        z: { type: 'number', description: 'Stage center Z in meters (default 0).' },
        headingDeg: { type: 'number', description: 'Facing / travel direction in degrees (default 0).' }
      },
      required: ['kind', 'performers'],
      additionalProperties: false
    }
  },
  {
    name: 'choreograph_entities',
    description:
      'Retarget existing PERSON entities into a choreography routine: keeps their assets and labels but replaces their timeline with a fresh dance/fight/chase built around the group. Same routine options as spawn_choreography, plus entityIds. The performer count comes from the list and the routine centers on the group, so there is no x/z.',
    inputSchema: {
      type: 'object',
      properties: {
        entityIds: { type: 'array', items: { type: 'string' }, description: 'Person entity ids from get_state.' },
        kind: { type: 'string', enum: ['dance', 'fight', 'chase'], description: 'Routine type.' },
        style: { type: 'string', description: 'Style id from list_choreography_options.' },
        durationS: { type: 'number', description: 'Seconds to fill (defaults to the active shot duration).' },
        bpm: { type: 'number', description: 'Dance tempo in beats/min (default 116).' },
        formation: {
          type: 'string',
          enum: ['line', 'twoRows', 'vShape', 'circle', 'diamond'],
          description: 'Dance starting formation.'
        },
        canon: { type: 'boolean', description: 'Dance: stagger performers into a wave (canon).' },
        mirror: { type: 'boolean', description: 'Dance: mirror odd performers (fight: mirror stances).' },
        formationChange: { type: 'boolean', description: 'Dance: walk to a fresh formation between phrases.' },
        ending: { type: 'string', description: 'Fight: finish | sparring. Chase: caught | escape.' },
        seed: { type: 'number', description: 'Optional PRNG seed (randomized if omitted).' }
      },
      required: ['entityIds', 'kind'],
      additionalProperties: false
    }
  },
  {
    name: 'list_motion_presets',
    description:
      'List the single-performer motion-preset library (fight / dance / gesture / everyday / sport / stunt) as { id, name, category, duration }. These are the motions choreography routines are built from. Optionally filter by category.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['fight', 'dance', 'gesture', 'stunt', 'sport', 'everyday'],
          description: 'Optional category filter.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_camera_moves',
    description:
      'List the classic camera-move presets (orbits, cranes, drone follows, vertigo dolly-zoom, whip pan…) with ids, categories, and descriptions. Call before apply_camera_move.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'apply_camera_move',
    description:
      "Apply a classic camera-move preset to the active shot camera: generates a full set of camera marks over the shot built around a subject, riding along if the subject moves (e.g. drone-follow a flying plane). Track-style moves also enable aim-lock. Replaces the camera's existing marks.",
    inputSchema: {
      type: 'object',
      properties: {
        presetId: {
          type: 'string',
          description:
            'Preset id from list_camera_moves (e.g. "orbit-180", "follow-behind", "vertigo-dolly-zoom").'
        },
        entityId: {
          type: 'string',
          description: 'Subject to build the move around. Omit to use the first person in the scene.'
        }
      },
      required: ['presetId'],
      additionalProperties: false
    }
  },
  {
    name: 'set_track_subject',
    description:
      'Aim-lock the shot camera onto an entity: the camera stays pointed at it no matter how its position moves (marks, recordings, presets). Pass no entityId to turn tracking off.',
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string', description: 'Entity id to track; omit to disable tracking.' },
        trackHeight: { type: ['number', 'null'], description: 'Optional aim height above subject feet in meters; null resets to default chest height.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'snap_to_ground',
    description: 'Drop an entity so it rests on the ground plane (y = 0 at its feet).',
    inputSchema: {
      type: 'object',
      properties: { entityId: { type: 'string', description: 'Entity id from get_state.' } },
      required: ['entityId'],
      additionalProperties: false
    }
  },
  {
    name: 'set_time',
    description: 'Scrub the timeline playhead to time t (seconds).',
    inputSchema: {
      type: 'object',
      properties: { t: { type: 'number', description: 'Time in seconds.' } },
      required: ['t'],
      additionalProperties: false
    }
  },
  {
    name: 'play',
    description: 'Start timeline playback from the current playhead.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'stop',
    description: 'Stop timeline playback.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'screenshot',
    description:
      'Capture the current shot camera at the playhead in the active shot aspect ratio (default 720p, labels hidden, matching reference.mp4). Set preview480p:true to check 480p Seedance legibility (270x480 in 9:16).',
    inputSchema: {
      type: 'object',
      properties: {
        resolution: { type: 'string', enum: ['auto', '720p', '1080p'], description: 'Target resolution (default 720p).' },
        preview480p: { type: 'boolean', description: 'Render at Seedance 480p scale (270x480 in 9:16) to verify silhouette and effect legibility.' },
        showLabels: { type: 'boolean', description: 'Include floating entity labels (default false).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_presets',
    description: 'List saved global stage presets (reusable staging setups) as { id, name, savedAt, entityCount }.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'save_preset',
    description: 'Save the current staging as a named global preset for reuse across projects.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Name for the preset.' } },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'apply_preset',
    description: 'Load a saved stage preset by id into the current scene.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Preset id from list_presets.' } },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'import_scan',
    description:
      "Import a Gaussian-splat / photogrammetry scan (.ply/.splat/.spz/.ksplat) as an environment. The file is copied into the project's scans/ folder and attached to the current scene. Scans are editor-only reference geometry — visible while you block, never rendered into any export pass. Returns the created scan (id, name, transform).",
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: { type: 'string', description: 'Absolute path to the scan file (.ply/.splat/.spz/.ksplat).' }
      },
      required: ['sourcePath'],
      additionalProperties: false
    }
  },
  {
    name: 'set_scan_transform',
    description:
      'Position, rotate, scale, flip, or show/hide an imported scan. Omitted fields are left unchanged; position merges onto the current position. Set flipped:true to right an upside-down .splat export.',
    inputSchema: {
      type: 'object',
      properties: {
        scanId: { type: 'string', description: 'Scan id from get_state or import_scan.' },
        position: {
          type: 'object',
          properties: {
            x: { type: 'number', description: 'X in meters (+X right).' },
            y: { type: 'number', description: 'Y in meters (height).' },
            z: { type: 'number', description: 'Z in meters (-Z away).' }
          },
          additionalProperties: false,
          description: 'World position (partial; merged onto the current position).'
        },
        rotationDeg: { type: 'number', description: 'Yaw in degrees, clockwise from above.' },
        scale: { type: 'number', description: 'Uniform scale (min 0.01).' },
        visible: { type: 'boolean', description: 'Editor-viewport visibility.' },
        flipped: { type: 'boolean', description: 'Pitch the scan 180° to right upside-down (Y-down) .splat exports.' }
      },
      required: ['scanId'],
      additionalProperties: false
    }
  },
  {
    name: 'remove_scan',
    description: 'Remove an imported scan from the current scene (the copied file is left on disk).',
    inputSchema: {
      type: 'object',
      properties: { scanId: { type: 'string', description: 'Scan id from get_state or import_scan.' } },
      required: ['scanId'],
      additionalProperties: false
    }
  },
  {
    name: 'set_reference',
    description:
      'Attach a reference video to the active shot (the Motion Previs Studio handoff v1). The clip is copied into the project’s refs/ folder and shown as a ghost underlay (or picture-in-picture) so you can match blocking against it by eye. videoPath is an absolute path to the source clip.',
    inputSchema: {
      type: 'object',
      properties: {
        handoffVersion: {
          type: 'number',
          enum: [1],
          description: 'Motion Previs handoff protocol version. Omit only for legacy clients.'
        },
        videoPath: { type: 'string', description: 'Absolute path to the reference video file.' },
        mode: { type: 'string', enum: ['ghost', 'pip'], description: 'Underlay style: ghost overlay (default) or picture-in-picture.' },
        opacity: { type: 'number', description: 'Underlay opacity 0..1 (default 0.5).' }
      },
      required: ['videoPath'],
      additionalProperties: false
    }
  }
]

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name))

/* ------------------------------ control call ---------------------------- */

const NOT_RUNNING = "Blockout isn't running — launch the app first."

async function callControl(action, params) {
  let config
  for (const file of DISCOVERY_FILES) {
    try {
      const candidate = JSON.parse(await readFile(file, 'utf-8'))
      if (Number.isInteger(candidate?.port) && typeof candidate?.token === 'string') {
        config = candidate
        break
      }
    } catch {
      // Try the next current/legacy discovery location.
    }
  }
  if (!config || (config.protocolVersion !== undefined && config.protocolVersion !== 1) ||
    (config.app !== undefined && config.app !== 'blockout')) {
    return { error: NOT_RUNNING }
  }
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.token}`
      },
      body: JSON.stringify({ action, params: params ?? {} })
    })
    return { response: await res.json() }
  } catch {
    return { error: NOT_RUNNING }
  }
}

/* ---------------------------- JSON-RPC plumbing ------------------------- */

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function reply(id, result) {
  write({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  write({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handleToolCall(id, params) {
  const name = params?.name
  const args = params?.arguments ?? {}
  if (!TOOL_NAMES.has(name)) {
    reply(id, { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true })
    return
  }
  const { response, error } = await callControl(name, args)
  if (error) {
    reply(id, { content: [{ type: 'text', text: error }], isError: true })
    return
  }
  // Image special-case: an ok screenshot returns base64 PNG data.
  if (response && response.ok && response.data && typeof response.data.imageBase64 === 'string') {
    reply(id, { content: [{ type: 'image', data: response.data.imageBase64, mimeType: 'image/png' }] })
    return
  }
  reply(id, {
    content: [{ type: 'text', text: JSON.stringify(response) }],
    isError: response && response.ok === false
  })
}

async function handle(msg) {
  const { id, method, params } = msg
  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'blockout', version: '1.0.0' }
      })
      return
    case 'notifications/initialized':
      return // notification, no reply
    case 'tools/list':
      reply(id, { tools: TOOLS })
      return
    case 'tools/call':
      await handleToolCall(id, params)
      return
    case 'ping':
      reply(id, {})
      return
    default:
      // Notifications (no id) are ignored; requests get method-not-found.
      if (id !== undefined && id !== null) replyError(id, -32601, `Method not found: ${method}`)
      return
  }
}

/* ------------------------------- stdin loop ----------------------------- */

let buffer = ''
process.stdin.setEncoding('utf-8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue // ignore non-JSON lines
    }
    void handle(msg)
  }
})
process.stdin.on('end', () => process.exit(0))
