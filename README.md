# Cortex Prime for Foundry VTT

An unofficial game system for playing Cortex Prime in Foundry Virtual Tabletop **V14**.

You build your game's trait sets and actor kinds in the world settings, and the PC and GMC sheets,
the pool builder and the chat cards follow that configuration. Highlights:

- Configurable trait sets (distinctions, attributes, skills, roles and your own), with SFX,
  sub-traits, statements and per-set options.
- A pool builder fed from sheets, assets, complications and the scene, with plot point costs shown
  before you roll.
- Roll cards that pick total and effect dice, track hitches and opportunities, and handle tests and
  contests between players and the GM.
- Plot points for players and the GM's bank, assets and complications, stress and trauma, the doom
  pool and other optional mods, each behind its own switch.
- Action Order in combat instead of initiative.

The rules are not included: you need your own copy of the Cortex Prime Game Handbook to play.
The system is in active development, so back up your worlds before updating.

## Installing

In Foundry's Setup, go to **Game Systems → Install System** and paste this manifest URL:

```
https://github.com/big-egg-o/cortex-prime/releases/latest/download/system.json
```

Foundry then offers updates whenever a newer release is published. Each release lists its
changes on the [releases page](https://github.com/big-egg-o/cortex-prime/releases).

## Characters

Back up the world in Foundry Setup before opening it with this version. In a test world, use
**Create Actor → Player character** or **GMC**. **Game Configuration → Layout for all player
characters** selects the shared PC layout. In **Edit sheet**, a GM can add blocks to a GMC.
Hiding a block keeps its contents, and adding it again restores them. The PC sheet shows the
current plot point balance. Selecting dice previews the pool's cost or gain. An unlinked PC token
keeps its own balance. Its sheet and roll cards charge that copy.
**Review pool** opens the Pool Builder for the current user.

A location is a GMC with a **Scene distinctions** block. While its token is in the scene a
player views, the Pool Builder lists its scene distinctions under **Scene distinctions** for
everyone, with **Add** and **Hinder**, and no permission on the location's sheet is needed. A
hidden token counts, so the GM can put a location in a scene without showing it on the map. A
location with no token in the scene isn't listed. Only the scene distinctions are shown, nothing
else from the location's sheet. In Game Configuration, the **Scene distinctions** feature marks
which sets hold them; the default set has it.

The classic character type is retired. **Create Actor** no longer offers it. When a world
loads, the GM's client converts every stored classic character in place: one of the PC layout's
kind becomes a PC, and any other kind becomes a GMC with the blocks its kind showed. This covers
world actors and characters in the world's own unlocked compendiums. Each keeps its ID, name,
traits, ownership and tokens, and unlinked tokens keep their own changes. Characters in a locked
or module compendium stay classic until imported. An imported one is converted at the next load,
and until then its sheet still offers **Create PC copy in world** and **Create GMC copy in world**.

To roll back, stop Foundry, restore the previous system version, and restore the matching
pre-upgrade world backup in Setup. A world restore returns play and world settings to the time
of that backup.

## Taken out in combat

When a character is taken out, the GM's client marks it defeated in every combat and gives it
Foundry's defeated status, which shows on its tokens. This covers a complication past d12, a
stressed-out or out-of-the-game character, an extra taken out by stress and a mob or boss that
has lost its last die. Coming back clears both marks: **Back for a new scene**, a restful scene,
**Reinstate**, recovery, or a complication stepped down or removed. A take-out from losing a test
or contest stays on its card, so the GM marks that one in the tracker by hand. Marks the GM sets
or clears by hand stay until the character's state changes again.

## Optional mods

Open **Game Settings → Cortex Prime → Configure trait sets and actor kinds** to choose mods for the world. Each
switch starts off. **Export** saves the configuration, including its switches. **Import** opens
it as a draft for the GM to review and **Save**.

| Mod | Where it applies |
| --- | --- |
| Rating Distinctions | PC edit sheets show guidance for assigning different die ratings to distinctions. |
| Highlighting Other Traits | On the PC edit sheet, choose two traits from one other set under a distinction. Save the pair, then use **Apply highlights** once before other creation step-ups. A trait already at d12 stays there. |
| Starting Plot Points | **Start session** adds one plot point per assigned player to their PC’s carried balance. Two players sharing one PC add two to that wallet. |
| Static Difficulty | When starting a test, select a difficulty level and enter the result of any applicable complication roll. The chat card records the target. |
| Doom Pool | The GM's **Plot points** window shows the doom pool. Add a die, step one up or spend one by hand, or spend the d6 (or the smallest larger die) as 1 PP. Choose a scene effect to spend one die, or two to end the scene. The chat record shows the dice spent and the remaining pool. The GM narrates the effect. Once per roll, the GM's hitch choice can feed the pool instead of making a complication. The largest chosen hitch adds a die of its size, or steps up a doom die of that size or larger. Each further hitch steps that die once more, and the player gains 1 PP. With the mod on, **Start session** starts the doom pool instead of filling the bank. The pool is set to the starting dice (d6 d6 unless the GM saves others) and leftover dice are lost. With **Keep leftover dice**, the pool carries over, and any starting die it can't match with one of that size or larger is added. In the pool builder, a GM can add dice from the doom pool. A doom roll works like difficulty dice: it keeps two results, it has an effect die, and its 1s are the players' opportunities. For a test the rolled dice stay in the pool. An added result is paid by spending that die from the pool in the **Plot points** window, not with a PP, and the card says so. In a contest, doom dice added to the pool leave the doom pool when it is rolled. The bank doesn't use the pool yet. |
| Statements as Distinction Alternates | PC sheets use other trait sets in place of distinctions. Enable **Trait statements** on the sets the table uses. Switching back restores the PC’s stored distinctions. |
| Roles | Mark the set that holds your roles with the **Roles** feature. PC edit sheets show the usual starting array for that many roles and note ratings that differ from it. |
| Specialties | Turn on **Sub-traits** for the skills set and add specialties under a skill. On the play sheet each rated specialty gets its own pool button; its dice join the skill's, at no plot point cost. The roll card notes a second specialty, or a specialty without its skill. |
| Skill and Specialty Split | As Specialties, but a specialty's dice replace its skill's dice in the pool. Wins over Specialties when both are on. |
| Stress and Trauma tracks | In Game Configuration, use **Add Stress set to PC layout** or **Add Trauma set to PC layout**. Rename the types or add more in the draft, then save. In the PC edit sheet, record one die per affected type. The GM can use **Rest this PC** on one sheet or **Restful scene** in the trait tracker to step down every stress type on the participating PCs. Trauma retains its rating. A GMC with a Stress block can also have types of its own: in its edit sheet, **Add a type for this GMC only** adds one to the block, even when the set is fixed. PCs keep the configured types. |
| Pushing Stress | Turn on **Pushing Stress** with Stress. On the PC play sheet, the owner's **Push** button on a stress type adds that die to their own pool, and the roll charges 1 PP for it. After the roll the type steps up once. When the GM finishes the roll's hitches, each hitch put on the pushed stress steps it up once more and pays the player 1 PP. Past d12 the PC is stressed out. |
| Stress in a roll | With Stress on, the pool builder lists other PCs' stress of d6 or more under **Others' stress**, for the side opposing them. One type of a PC counts free. A second type of the same PC is flagged on the card, and the GM pays that player 1 PP by hand. Your own d4 stress goes into your own pool and earns 1 PP; after the roll, remove it on the sheet, or step it up if you rolled a hitch. Your larger stress is pushed instead (Pushing Stress). GMCs hold no stress. |
| Stress from a test or contest card | With Stress on, the GM's **Apply consequence** dialog also lists the PC's stress types. Pick one to give the harm as stress of the offered die instead of a complication. A PC with a stress type who would be taken out doesn't pay 1 PP to stay in: the card's **Take stress instead** button costs nothing, and the dialog then offers that harm as stress first. Past d12 the PC is stressed out and gains trauma of the same name. If that trauma type is missing, nothing is written. |
| Recovering stress and trauma | The GM's **Recovery test** on a stress or trauma type puts d8 d8 plus that die in the GM's pool. Roll it and start a test from its card; once the test has its result, the test card's **Apply recovery** opens Recover filled in with it (beaten or not, the largest effect die, the roller's hitches) for the GM to confirm. **Recovery test** in the trait tracker does the same for a complication. Or roll fitting traits against d8 d8 plus the die, then the GM clicks **Recover** on that stress or trauma type in the PC's play sheet and enters the result. Beaten stress is removed by a larger effect die and otherwise steps down once. Beaten trauma steps down once, whatever the effect die. A failed test changes nothing, but each hitch steps the die up; trauma past d12 takes the PC out of the game. On a beaten test with a hitch, the sheet reminds the GM of the optional new harm for 1 PP. Your own d4 trauma goes into your own pool and earns 1 PP, like d4 stress. |

## Action Order in combat

Combats use Action Order (Handbook p. 98) instead of initiative, so there is nothing to roll.
After **Begin Combat**, the GM clicks the hand-off button on the combatant who goes first. On each
turn, the GM or the owner of the combatant whose turn it is clicks the hand-off button on whoever
acts next. Only those who haven't acted this round can be picked, and those who have acted are
greyed out with a check mark. Once everyone has acted, the last to act picks who opens the next
round, themselves included. Defeated combatants are skipped. The line under the tracker says whose
pick it is. **End Combat** ends the order. While the order runs, tests and contests use the usual
cards.

## Known limitations

- English only.
- No compendium content: you set up your game's trait sets and characters yourself.
- Not yet built: Hero Dice, Crisis Pools, Life Points, Scale, Action-Based Resolution and Shaken
  and Stricken. Starting Plot Points supports only the additive variant, and some Specialties
  variants are not built.
- A take-out from losing a test or contest is not marked in the combat tracker automatically.
- The doom pool is not used by the GM's bank yet.
- In Foundry V14 (seen on 14.369), an unlinked token that still has its actor's name can lose
  earlier changes to its actor after a reload. This is a Foundry issue; renaming the token avoids it.

## Reporting problems

Please open an issue on the [issue tracker](https://github.com/big-egg-o/cortex-prime/issues) with
your Foundry version, the system version, and the steps that lead to the problem.

## Development

You need Node.js 24. `npm ci` installs the tools, `npm run lint` checks the code and `npm test` runs
the unit tests. The game rules live in `module/rules/` as plain functions with no Foundry
dependency; the sheets, apps and chat cards call into them.

## License

The code in this repository is released under the [MIT License](LICENSE).

This is an unofficial, free fan project. It contains no text from the Cortex Prime Game Handbook;
you need your own copy of the rules to play. Cortex and Cortex Prime are trademarks of their
respective owners, who are not affiliated with or endorsing this project.
