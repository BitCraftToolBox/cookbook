import axios from 'axios';

export interface DiscordEmbed {
    title: string;
    description: string;
    footer?: { text: string };
    color?: number;
    url?: string;
}

export async function postToWebhook(embed: DiscordEmbed, url: string): Promise<void> {
    const webhookData = {
        embeds: [embed]
    };

    return axios.post(url, webhookData)
        .then(() => {
            console.log('Posted to primary webhook:', embed.title);
        })
        .catch(err => {
            console.error('Error posting to primary webhook:', err);
        })
}

export const Colors = {
    SUCCESS: 0x008000,  // Green
    WARNING: 0x808000,  // Yellow
    ERROR: 0x800000     // Red
} as const;
