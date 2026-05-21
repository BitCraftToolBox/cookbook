import {
    type EventContext,
    DbConnection,
    RemoteTables,

    CraftingRecipeDesc,
    InputItemStack,
    ItemStack,
    ItemType,
    PublicProgressiveActionState
} from './bindings/src'
import dotenv from 'dotenv';
import schedule from 'node-schedule';
import {Colors, DiscordEmbed, postToWebhook} from "./webhook";

dotenv.config();

const seenCrafts = new Set();
const watchClaims = new Set();
if (process.env.BIGCRAFT_CLAIM) {
    let watchClaim = BigInt(process.env.BIGCRAFT_CLAIM);
    watchClaims.add(watchClaim);
} else {
    watchClaims.add(144115188087262216n);
}
const effortThreshold = parseInt(process.env.BIGCRAFT_EFFORT || "15000");
if (!process.env.WEBHOOK_CRAFTMON) {
    console.error('WEBHOOK_CRAFTMON environment variable not set');
    process.exit(1);
}
const webhookURLCraftMon = process.env.WEBHOOK_CRAFTMON;
const webhookURLTaskReset = process.env.WEBHOOK_TASKRESET;

function formatCraftName(craft: CraftingRecipeDesc, db: RemoteTables) {
    const inputs = craft.consumedItemStacks;
    const outputs = craft.craftedItemStacks;

    function getItemName(i: InputItemStack | ItemStack) {
        const itemDesc = i.itemType.tag == ItemType.Item.tag
            ? db.itemDesc.id.find(i.itemId)?.name
            : db.cargoDesc.id.find(i.itemId)?.name;
        if (!itemDesc) {
            return i.itemType.tag + ' ' + i.itemId;
        }
        return itemDesc;
    }

    return craft.name
        .replace("{1}", getItemName(inputs[0]) ?? '')
        .replace("{0}", getItemName(outputs[0]) ?? '');
}

function announceCraft(craftName: string, craftCount: number, professionInfo: string, ownerName: string, totalEffort: number, buildingName: string) {
    const embed: DiscordEmbed = {
        title: 'Shared craft started!',
        description: `**${craftName}** x${craftCount}\n**Total Effort:** ${totalEffort}\n**Profession:** ${professionInfo}\n**Owner:** ${ownerName}\n**At:** ${buildingName}`,
        color: Colors.SUCCESS,
    }
    postToWebhook(embed, webhookURLCraftMon);
}

function onCraftInsert(ctx: EventContext, craft: PublicProgressiveActionState) {
    if (ctx.event.tag == 'SubscribeApplied') {
        return;
    }
    if (seenCrafts.has(craft.entityId)) {
        return;
    }
    seenCrafts.add(craft.entityId);
    const progressiveAction = ctx.db.progressiveActionState.entityId.find(craft.entityId);
    if (!progressiveAction) {
        console.error('Parent craft not found:', craft.entityId);
        return;
    }
    const playerId = craft.ownerEntityId;
    const playerName = ctx.db.playerUsernameState.entityId.find(playerId)?.username;
    if (!playerName) {
        console.error('Player not found:', playerId);
        return;
    }
    const buildingId = craft.buildingEntityId;
    const building = ctx.db.buildingState.entityId.find(buildingId);
    if (!building) {
        console.error('Building not found:', buildingId);
        return;
    }
    if (!watchClaims.has(building.claimEntityId)) {
        return;
    }
    let isMember = false;
    for (const membership of ctx.db.claimMemberState.iter()) {
        if (membership.claimEntityId == building.claimEntityId && membership.playerEntityId == playerId) {
            isMember = true;
            break;
        }
    }
    if (!isMember) {
        return;
    }
    const buildingDesc = ctx.db.buildingDesc.id.find(building.buildingDescriptionId);
    if (!buildingDesc) {
        console.error('Building description not found:', building.buildingDescriptionId);
        return;
    }
    const buildingName = buildingDesc.name;
    const craftDesc = ctx.db.craftingRecipeDesc.id.find(progressiveAction.recipeId);
    if (!craftDesc) {
        console.error('Crafting recipe description not found:', progressiveAction.recipeId);
        return;
    }
    const singleEffort = craftDesc.actionsRequired;
    const totalEffort = progressiveAction.craftCount * singleEffort;
    const remainingEffort = totalEffort - progressiveAction.progress;
    if (remainingEffort < effortThreshold) {
        return;
    }
    const craftName = formatCraftName(craftDesc, ctx.db);
    const craftReqs = craftDesc.levelRequirements
        .map(r => {
            const skillName = ctx.db.skillDesc.id.find(r.skillId)?.name;
            const skillLevel = Math.max(Math.floor(r.level / 10), 1);
            return `${skillName} Tier ${skillLevel}`;
        })
        .join(', ');

    announceCraft(craftName, progressiveAction.craftCount, craftReqs, playerName, totalEffort, buildingName);
}

function onConnect(conn: DbConnection) {
    conn.subscriptionBuilder()
        .onApplied(() => {
            conn.db.publicProgressiveActionState.onInsert(onCraftInsert);
        })
        .subscribe([
            "SELECT * FROM public_progressive_action_state;",
            "SELECT * from progressive_action_state;",
            "SELECT * FROM player_username_state;",
            "SELECT * FROM building_state;",
            "SELECT * FROM claim_member_state;",
            "SELECT * FROM crafting_recipe_desc;",
            "SELECT * FROM skill_desc;",
            "SELECT * FROM item_desc;",
            "SELECT * FROM cargo_desc;",
            "SELECT * FROM building_desc;",
        ])
}

async function main() {

    if (webhookURLTaskReset) {
        const rule = new schedule.RecurrenceRule();
        rule.hour = [3, 7, 11, 15, 19, 23];
        rule.minute = 30;
        rule.tz = 'Etc/UTC';
        const embed: DiscordEmbed = {
            title: 'Task Reset Soon',
            description: '**Traveler tasks reset in 30 minutes.**',
            color: Colors.WARNING
        }
        schedule.scheduleJob(rule, async () => {
            try {
                await postToWebhook(embed, webhookURLTaskReset);
            } catch (err) {
                console.error('Error posting to task reset webhook:', err);
            }
        });
    }

    return new Promise<void>((resolve, reject) => {
        DbConnection.builder()
            .withUri('wss://' + process.env.BITCRAFT_HOST)
            .withModuleName('bitcraft-live-' + (process.env.REGION || '2'))
            .withToken(process.env.TOKEN)
            .withCompression('gzip')
            .withLightMode(true)
            .onConnect(onConnect)
            .onConnectError((_, err) => {
                if ((err as any)['wasClean']) {
                    resolve()
                } else {
                    reject(err);
                }
            })
            .onDisconnect(() => {
                resolve();
            })
            .build()
    });
}

main().then(() => {
    process.exit(0);
}).catch(error => {
    if (error['wasClean']) {
        process.exit(0);
    }
    console.error('Error:', error);
    process.exit(1);
});
