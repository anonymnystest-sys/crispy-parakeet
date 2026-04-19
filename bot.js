const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, ChannelType, REST, Routes, ThreadAutoArchiveDuration, Partials } = require('discord.js');
const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const fs = require('fs');
const yaml = require('js-yaml');
const blockedWordsModule = require('./blockedWords');
const userRolesModule = require('./userRoles');
const backup = require('discord-rebackup');

// Load config and resolve ${ENV_VAR} placeholders from environment
const rawConfig = fs.readFileSync('./config.yml', 'utf8')
    .replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] || '');
const config = yaml.load(rawConfig);

// ── latest.log setup (cleared on every restart, like Minecraft) ──────────────
const LOG_FILE = './latest.log';
fs.writeFileSync(LOG_FILE, '', 'utf8'); // wipe on start

function writeLog(level, args) {
    const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const line = `[${timestamp}] [${level}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
    fs.appendFileSync(LOG_FILE, line, 'utf8');
}

const _log   = console.log.bind(console);
const _warn  = console.warn.bind(console);
const _error = console.error.bind(console);

console.log   = (...a) => { _log(...a);   writeLog('INFO',  a); };
console.warn  = (...a) => { _warn(...a);  writeLog('WARN',  a); };
console.error = (...a) => { _error(...a); writeLog('ERROR', a); };
// ─────────────────────────────────────────────────────────────────────────────

// Initialize Express app for Web UI
const app = express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(session({
    secret: '7WpFDK81EiGpvvb88giCfiA2swsXGVciT1AgPLYv58Jq92caFLr1PdHs0q0a2s6u8KA2ZP8VDnDTh5qFJC603h4RKybExatsByjp',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 3600000 }
}));
// Serve static files but exclude HTML files from public folder
app.use(express.static('public', {
    index: false,
    setHeaders: (res, path) => {
        if (path.endsWith('.html')) {
            res.status(404).end();
        }
    }
}));

// Hardcoded rules - not from config
const SERVER_RULES = `**Server Rules:**
**IMPORTANT! FOLLOW DISCORD TOS** - https://discord.com/terms

1. **Be Respectful** - Treat everyone with kindness and respect
2. **No swearing** - Like the rule says
3. **No Spam** - Don't flood channels with messages or mentions
4. **No NSFW Content** - Keep all content appropriate for all ages
5. **No Advertising** - Don't promote other servers or products
6. **No Harassment** - Bullying and harassment will result in immediate ban
7. **English Only** - Please communicate in English in public channels
8. **Listen to Staff** - Follow instructions from moderators and admins
9. **No Impersonation** - Don't pretend to be someone else

React with below to verify and gain access to the server.`;

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessageTyping
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.ThreadMember]
});

const activeTickets = new Map();
const bannedTickets = new Map();
const modTickets = new Map();
const warnCount = new Map(); // tracks blocked word usage per user
const tempVoiceChannels = new Set(); // tracks bot-created VC channels
const threadOwners = new Map(); // key: threadId, value: userId of thread creator
const blockedWordCounts = new Map(); // key: `${guildId}-${userId}`, value: count

// Logging function
function logCommand(commandName, userId, username, guildId, success = true, details = '') {
    const timestamp = new Date().toISOString();
    const logEntry = `Command: /${commandName} | User: ${username} (${userId}) | Guild: ${guildId}${details ? ' | ' + details : ''}`;
    console.log(logEntry);
    fs.appendFileSync('command_logs.txt', `[${timestamp}] ${logEntry}\n`, 'utf8');
}

// Check if user is admin
function isAdmin(member) {
    return member.permissions.has(PermissionFlagsBits.Administrator);
}

client.once('ready', async () => {
    console.log(`Bot is online as ${client.user.tag}`);
    
    // Register slash commands
    const commands = [
        {
            name: 'setup-verify',
            description: 'Setup verification message in current channel (Admin only)'
        },
        {
            name: 'setup-ticket',
            description: 'Setup ticket panel in current channel (Admin only)'
        },
        {
            name: 'add-blocked-word',
            description: 'Add a word to the blocked list (Admin only)',
            options: [{
                name: 'word',
                type: 3,
                description: 'The word to block',
                required: true
            }]
        },
        {
            name: 'remove-blocked-word',
            description: 'Remove a word from the blocked list (Admin only)',
            options: [{
                name: 'word',
                type: 3,
                description: 'The word to unblock',
                required: true
            }]
        },
        {
            name: 'list-blocked-words',
            description: 'List all blocked words (Admin only)'
        },
        {
            name: 'close-ticket',
            description: 'Close the current ticket (Admin only)'
        },
        {
            name: 'ban-user',
            description: 'Ban a user and create a ban appeal ticket (Admin only)',
            options: [{
                name: 'user',
                type: 6,
                description: 'The user to ban',
                required: true
            }]
        },
        {
            name: 'appeal',
            description: 'Create a ban appeal ticket (Banned users only)'
        },
        {
            name: 'backup-create',
            description: 'Create a backup of the server (Admin only)'
        },
        {
            name: 'backup-load',
            description: 'Load a server backup (Admin only)',
            options: [{
                name: 'backup-id',
                type: 3,
                description: 'The backup ID to load',
                required: true
            }]
        },
        {
            name: 'backup-list',
            description: 'List all server backups (Admin only)'
        },
        {
            name: 'backup-info',
            description: 'Get information about a backup (Admin only)',
            options: [{
                name: 'backup-id',
                type: 3,
                description: 'The backup ID to get info about',
                required: true
            }]
        },
        {
            name: 'backup-delete',
            description: 'Delete a server backup (Admin only)',
            options: [{
                name: 'backup-id',
                type: 3,
                description: 'The backup ID to delete',
                required: true
            }]
        },
        {
            name: 'purge',
            description: 'Delete multiple messages from the channel (Admin only)',
            options: [{
                name: 'amount',
                type: 4,
                description: 'Number of messages to delete (1-100)',
                required: true,
                min_value: 1,
                max_value: 100
            }]
        },
        {
            name: 'lockdown',
            description: 'Lock/unlock the channel (Admin only)',
            options: [{
                name: 'action',
                type: 3,
                description: 'Lock or unlock the channel',
                required: true,
                choices: [
                    { name: 'Lock', value: 'lock' },
                    { name: 'Unlock', value: 'unlock' }
                ]
            }]
        },
        {
            name: 'close-thread',
            description: 'Close a forum thread (read-only, no new messages) (Thread creator or Admin only)'
        }
    ];

    const rest = new REST({ version: '10' }).setToken(config.discord.token);

    try {
        console.log('Registering slash commands...');
        
        for (const guild of client.guilds.cache.values()) {
            await rest.put(
                Routes.applicationGuildCommands(client.user.id, guild.id),
                { body: commands }
            );
        }
        
        console.log('Slash commands registered!');
    } catch (error) {
        console.error('Error registering commands:', error);
    }
    
    console.log('Command logging enabled - logs saved to command_logs.txt');
    
    // Auto-setup verify and ticket messages
    await autoSetupMessages();
});

// Auto-setup messages on bot start
async function autoSetupMessages() {
    try {
        console.log('Auto-setting up verify and ticket messages...');
        
        // Setup verify channel
        if (config.channels.verify) {
            try {
                const verifyChannel = await client.channels.fetch(config.channels.verify);
                
                // Delete old bot messages
                const oldMessages = await verifyChannel.messages.fetch({ limit: 100 });
                const botMessages = oldMessages.filter(m => m.author.id === client.user.id);
                
                for (const msg of botMessages.values()) {
                    await msg.delete().catch(() => {});
                }
                
                // Send new verify message
                const embed = new EmbedBuilder()
                    .setTitle('Verification Required')
                    .setDescription(SERVER_RULES)
                    .setColor('#00ff00')
                    .setFooter({ text: 'Click the button below to verify' });
                
                const row = new ActionRowBuilder()
                    .addComponents(
                        new ButtonBuilder()
                            .setCustomId('verify')
                            .setLabel('I Agree - Verify Me')
                            .setStyle(ButtonStyle.Success)
                    );
                
                await verifyChannel.send({ embeds: [embed], components: [row] });
                console.log('Verify message setup in channel:', verifyChannel.name);
            } catch (error) {
                console.error('Error setting up verify channel:', error.message);
            }
        }
        
        // Setup ticket channel
        if (config.channels.ticket) {
            try {
                const ticketChannel = await client.channels.fetch(config.channels.ticket);
                
                // Delete old bot messages
                const oldMessages = await ticketChannel.messages.fetch({ limit: 100 });
                const botMessages = oldMessages.filter(m => m.author.id === client.user.id);
                
                for (const msg of botMessages.values()) {
                    await msg.delete().catch(() => {});
                }
                
                // Send new ticket panel
                const embed = new EmbedBuilder()
                    .setTitle('🎫 Support Ticket System')
                    .setDescription('Need help? Click the button below to create a private support ticket.\n\nOur staff will assist you as soon as possible!')
                    .setColor('#0099ff')
                    .setFooter({ text: 'Ticket System' });
                
                const row = new ActionRowBuilder()
                    .addComponents(
                        new ButtonBuilder()
                            .setCustomId('create_ticket')
                            .setLabel('📩 Create Ticket')
                            .setStyle(ButtonStyle.Primary)
                    );
                
                await ticketChannel.send({ embeds: [embed], components: [row] });
                console.log('✅ Ticket panel setup in channel:', ticketChannel.name);
            } catch (error) {
                console.error('❌ Error setting up ticket channel:', error.message);
            }
        }
        
        // Setup mod ticket channel
        if (config.channels.mod_ticket) {
            try {
                const modTicketChannel = await client.channels.fetch(config.channels.mod_ticket);
                
                // Delete old bot messages
                const oldMessages = await modTicketChannel.messages.fetch({ limit: 100 });
                const botMessages = oldMessages.filter(m => m.author.id === client.user.id);
                
                for (const msg of botMessages.values()) {
                    await msg.delete().catch(() => {});
                }
                
                // Send new mod ticket panel
                const embed = new EmbedBuilder()
                    .setTitle('🎮 Mod Support Ticket System')
                    .setDescription('Need help with the mod? Click the button below to create a private mod support ticket.\n\nOur mod support team will assist you as soon as possible!')
                    .setColor('#9b59b6')
                    .setFooter({ text: 'Mod Support System' });
                
                const row = new ActionRowBuilder()
                    .addComponents(
                        new ButtonBuilder()
                            .setCustomId('create_mod_ticket')
                            .setLabel('🎮 Mod Support')
                            .setStyle(ButtonStyle.Secondary)
                    );
                
                await modTicketChannel.send({ embeds: [embed], components: [row] });
                console.log('✅ Mod ticket panel setup in channel:', modTicketChannel.name);
            } catch (error) {
                console.error('❌ Error setting up mod ticket channel:', error.message);
            }
        }
        
    } catch (error) {
        console.error('Error in auto-setup:', error);
    }
}

async function setupVerifyMessage(channel) {
    try {
        const messages = await channel.messages.fetch({ limit: 10 });
        
        const botMessage = messages.find(m => m.author.id === client.user.id && m.embeds.length > 0);
        
        if (!botMessage) {
            const embed = new EmbedBuilder()
                .setTitle('Verification Required')
                .setDescription(SERVER_RULES)
                .setColor('#00ff00')
                .setFooter({ text: 'Click the button below to verify' });
            
            const row = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('verify')
                        .setLabel('I Agree - Verify Me')
                        .setStyle(ButtonStyle.Success)
                );
            
            await channel.send({ embeds: [embed], components: [row] });
            return true;
        }
        return false;
    } catch (error) {
        console.error('Error setting up verify message:', error);
        return false;
    }
}

client.on('guildMemberAdd', async (member) => {
    try {
        // Check if user had a role before (verified or banned)
        const savedRole = userRolesModule.getUserRole(member.id, member.guild.id);
        
        if (savedRole) {
            if (savedRole === 'verified') {
                const verifiedRole = member.guild.roles.cache.get(config.roles.verified);
                if (verifiedRole) {
                    await member.roles.add(verifiedRole);
                }
            } else if (savedRole === 'banned') {
                const bannedRole = member.guild.roles.cache.get(config.roles.banned);
                if (bannedRole) {
                    await member.roles.add(bannedRole);
                    
                    // Send message to banned channel
                    try {
                        const bannedChannel = await client.channels.fetch(config.channels.banned);
                        const bannedEmbed = new EmbedBuilder()
                            .setTitle('🚫 Banned User Returned')
                            .setDescription(`${member} has rejoined the server while banned.\n\nUse \`/appeal\` to create a ban appeal ticket.`)
                            .setColor('#ff0000')
                            .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
                            .addFields(
                                { name: '👤 User', value: `${member.user.tag}`, inline: true },
                                { name: '🆔 User ID', value: `${member.id}`, inline: true }
                            )
                            .setTimestamp();
                        
                        await bannedChannel.send({ content: `${member}`, embeds: [bannedEmbed] });
                    } catch (error) {
                        console.error('Error sending banned channel message:', error);
                    }
                }
            }
        }
        
        // Send welcome message (only if not banned)
        if (savedRole !== 'banned') {
            const channel = await client.channels.fetch(config.channels.welcome);
            
            const embed = new EmbedBuilder()
                .setTitle('🎉 Welcome to the Server!')
                .setDescription(`Hey ${member}! Welcome to **${member.guild.name}**!\n\nWe're excited to have you here!`)
                .setColor('#00ff00')
                .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '👤 Member Count', value: `You are member #${member.guild.memberCount}`, inline: true },
                    { name: '📅 Account Created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
                    { name: '📋 Next Steps', value: savedRole === 'verified' ? '✅ Your verified role has been restored!' : `Head over to <#${config.channels.verify}> to get verified and access the server!`, inline: false }
                )
                .setFooter({ text: `User ID: ${member.id}` })
                .setTimestamp();
            
            await channel.send({ content: `${member}`, embeds: [embed] });
        }
    } catch (error) {
        console.error('Error in guildMemberAdd:', error);
    }
});

client.on('interactionCreate', async (interaction) => {
    // Handle slash commands
    if (interaction.isChatInputCommand()) {
        const { commandName, user, member, guild } = interaction;
        
        // Allow /appeal command for banned users, check admin for all other commands
        if (commandName !== 'appeal' && commandName !== 'close-thread') {
            if (!isAdmin(member)) {
                logCommand(commandName, user.id, user.tag, guild.id, false, 'Permission denied - not admin');
                return interaction.reply({ content: '❌ Only administrators can use this command!', ephemeral: true });
            }
        }
        
        if (commandName === 'setup-verify') {
            const success = await setupVerifyMessage(interaction.channel);
            logCommand(commandName, user.id, user.tag, guild.id, success, `Channel: ${interaction.channel.name}`);
            
            if (success) {
                await interaction.reply({ content: 'Verification message has been set up!', ephemeral: true });
            } else {
                await interaction.reply({ content: 'Verification message already exists in this channel.', ephemeral: true });
            }
        }
        
        if (commandName === 'setup-ticket') {
            const embed = new EmbedBuilder()
                .setTitle('🎫 Support Ticket System')
                .setDescription('Need help? Click the button below to create a private support ticket.\n\nOur staff will assist you as soon as possible!')
                .setColor('#0099ff')
                .setFooter({ text: 'Ticket System' });
            
            const row = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('create_ticket')
                        .setLabel('📩 Create Ticket')
                        .setStyle(ButtonStyle.Primary)
                );
            
            await interaction.channel.send({ embeds: [embed], components: [row] });
            logCommand(commandName, user.id, user.tag, guild.id, true, `Channel: ${interaction.channel.name}`);
            await interaction.reply({ content: '✅ Ticket panel has been set up!', ephemeral: true });
        }
        
        if (commandName === 'add-blocked-word') {
            const word = interaction.options.getString('word');
            
            const success = blockedWordsModule.addBlockedWord(word);
            
            if (!success) {
                logCommand(commandName, user.id, user.tag, guild.id, false, `Word already blocked: ${word}`);
                return interaction.reply({ content: `The word "${word}" is already blocked!`, ephemeral: true });
            }
            
            logCommand(commandName, user.id, user.tag, guild.id, true, `Added word: ${word}`);
            await interaction.reply({ content: `Added "${word}" to blocked words list!`, ephemeral: true });
        }
        
        if (commandName === 'remove-blocked-word') {
            const word = interaction.options.getString('word');
            
            const blockedWords = blockedWordsModule.getBlockedWords();
            if (!blockedWords.includes(word)) {
                logCommand(commandName, user.id, user.tag, guild.id, false, `Word not found: ${word}`);
                return interaction.reply({ content: `The word "${word}" is not in the blocked list!`, ephemeral: true });
            }
            
            blockedWordsModule.removeBlockedWord(word);
            
            logCommand(commandName, user.id, user.tag, guild.id, true, `Removed word: ${word}`);
            await interaction.reply({ content: `Removed "${word}" from blocked words list!`, ephemeral: true });
        }
        
        if (commandName === 'list-blocked-words') {
            const words = blockedWordsModule.getBlockedWords();
            
            logCommand(commandName, user.id, user.tag, guild.id, true, `Listed ${words.length} words`);
            
            if (words.length === 0) {
                return interaction.reply({ content: 'No blocked words configured.', ephemeral: true });
            }
            
            const embed = new EmbedBuilder()
                .setTitle('ðŸš« Blocked Words')
                .setDescription(words.map((w, i) => `${i + 1}. ${w}`).join('\n'))
                .setColor('#ff0000')
                .setFooter({ text: `Total: ${words.length} words` });
            
            await interaction.reply({ embeds: [embed], ephemeral: true });
        }
        
        if (commandName === 'close-ticket') {
            if (!interaction.channel.name.startsWith('ticket-') && !interaction.channel.name.startsWith('banned-') && !interaction.channel.name.startsWith('mod-')) {
                logCommand(commandName, user.id, user.tag, guild.id, false, 'Not in a ticket channel');
                return interaction.reply({ content: '❌ This command can only be used in ticket channels!', ephemeral: true });
            }
            
            logCommand(commandName, user.id, user.tag, guild.id, true, `Closed ticket: ${interaction.channel.name}`);
            
            // Check if it's a mod ticket
            if (interaction.channel.name.startsWith('mod-')) {
                await closeModTicket(interaction);
            } else {
                await closeTicket(interaction);
            }
        }
        
        if (commandName === 'ban-user') {
            const targetUser = interaction.options.getUser('user');
            const targetMember = await interaction.guild.members.fetch(targetUser.id);
            
            if (!targetMember) {
                logCommand(commandName, user.id, user.tag, guild.id, false, 'User not found');
                return interaction.reply({ content: '❌ User not found in this server!', ephemeral: true });
            }
            
            try {
                const verifiedRole = interaction.guild.roles.cache.get(config.roles.verified);
                const bannedRole = interaction.guild.roles.cache.get(config.roles.banned);
                
                if (verifiedRole) await targetMember.roles.remove(verifiedRole);
                if (bannedRole) await targetMember.roles.add(bannedRole);
                
                // Save banned status
                userRolesModule.saveUserRole(targetUser.id, interaction.guild.id, 'banned');
                
                // Create ban appeal ticket
                await createBanTicket(interaction.guild, targetUser);
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Banned user: ${targetUser.tag}`);
                await interaction.reply({ content: `✅ User ${targetUser.tag} has been banned and a ban appeal ticket has been created.`, ephemeral: true });
            } catch (error) {
                console.error('Error banning user:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.reply({ content: '❌ Error banning user.', ephemeral: true });
            }
        }
        
        if (commandName === 'appeal') {
            // Check if user has banned role
            const bannedRole = interaction.guild.roles.cache.get(config.roles.banned);
            
            if (!member.roles.cache.has(config.roles.banned)) {
                logCommand(commandName, user.id, user.tag, guild.id, false, 'User is not banned');
                return interaction.reply({ content: '❌ This command is only for banned users!', ephemeral: true });
            }
            
            // Check if user already has a ban appeal ticket
            if (bannedTickets.has(user.id)) {
                logCommand(commandName, user.id, user.tag, guild.id, false, 'Already has ticket');
                return interaction.reply({ content: '❌ You already have an open ban appeal ticket!', ephemeral: true });
            }
            
            try {
                // Create ban appeal ticket
                await createBanTicket(interaction.guild, user);
                
                logCommand(commandName, user.id, user.tag, guild.id, true, 'Created appeal ticket');
                await interaction.reply({ content: '✅ Your ban appeal ticket has been created!', ephemeral: true });
            } catch (error) {
                console.error('Error creating appeal ticket:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.reply({ content: '❌ Error creating appeal ticket.', ephemeral: true });
            }
        }
        
        if (commandName === 'backup-create') {
            await interaction.deferReply({ ephemeral: true });
            
            try {
                const backupData = await backup.create(interaction.guild);
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Backup ID: ${backupData.id}`);
                
                const embed = new EmbedBuilder()
                    .setTitle('✅ Backup Created Successfully')
                    .setDescription(`Server backup has been created!`)
                    .addFields(
                        { name: '🆔 Backup ID', value: `\`${backupData.id}\``, inline: false },
                        { name: '📊 Size', value: `${(backupData.size / 1024).toFixed(2)} KB`, inline: true },
                        { name: '📅 Created', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true }
                    )
                    .setColor('#00ff00')
                    .setFooter({ text: 'Save this ID to restore the backup later' });
                
                await interaction.editReply({ embeds: [embed] });
            } catch (error) {
                console.error('Error creating backup:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.editReply({ content: '❌ Error creating backup. Make sure the bot has all necessary permissions.' });
            }
        }
        
        if (commandName === 'backup-load') {
            const backupId = interaction.options.getString('backup-id');
            
            await interaction.reply({ 
                content: '⚠️ **WARNING**: Loading a backup will DELETE all current channels, roles, and settings!\n\nReply with `CONFIRM` within 30 seconds to proceed.', 
                ephemeral: true 
            });
            
            const filter = m => m.author.id === user.id && m.content === 'CONFIRM';
            const collector = interaction.channel.createMessageCollector({ filter, time: 30000, max: 1 });
            
            collector.on('collect', async () => {
                await interaction.followUp({ content: '🔄 Loading backup... This may take a few minutes.', ephemeral: true });
                
                try {
                    await backup.load(backupId, interaction.guild);
                    
                    logCommand(commandName, user.id, user.tag, guild.id, true, `Loaded backup: ${backupId}`);
                    await interaction.followUp({ content: '✅ Backup loaded successfully!', ephemeral: true });
                } catch (error) {
                    console.error('Error loading backup:', error);
                    logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                    await interaction.followUp({ content: '❌ Error loading backup. Make sure the backup ID is correct.', ephemeral: true });
                }
            });
            
            collector.on('end', collected => {
                if (collected.size === 0) {
                    interaction.followUp({ content: '❌ Backup load cancelled - no confirmation received.', ephemeral: true });
                }
            });
        }
        
        if (commandName === 'backup-list') {
            await interaction.deferReply({ ephemeral: true });
            
            try {
                const backups = await backup.list();
                
                if (backups.length === 0) {
                    return interaction.editReply({ content: '📝 No backups found.' });
                }
                
                const embed = new EmbedBuilder()
                    .setTitle('📋 Server Backups')
                    .setDescription(backups.map((b, i) => `${i + 1}. \`${b.id}\` - <t:${Math.floor(b.createdTimestamp / 1000)}:R>`).join('\n'))
                    .setColor('#0099ff')
                    .setFooter({ text: `Total: ${backups.length} backup(s)` });
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Listed ${backups.length} backups`);
                await interaction.editReply({ embeds: [embed] });
            } catch (error) {
                console.error('Error listing backups:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.editReply({ content: '❌ Error listing backups.' });
            }
        }
        
        if (commandName === 'backup-info') {
            const backupId = interaction.options.getString('backup-id');
            await interaction.deferReply({ ephemeral: true });
            
            try {
                const backupInfo = await backup.fetch(backupId);
                
                const embed = new EmbedBuilder()
                    .setTitle('📊 Backup Information')
                    .addFields(
                        { name: '🆔 Backup ID', value: `\`${backupInfo.id}\``, inline: false },
                        { name: '🏷️ Server Name', value: backupInfo.name, inline: true },
                        { name: '📊 Size', value: `${(backupInfo.size / 1024).toFixed(2)} KB`, inline: true },
                        { name: '📅 Created', value: `<t:${Math.floor(backupInfo.createdTimestamp / 1000)}:F>`, inline: false },
                        { name: '📝 Channels', value: `${backupInfo.channels.categories.length} categories, ${backupInfo.channels.others.length} channels`, inline: true },
                        { name: '👥 Roles', value: `${backupInfo.roles.length} roles`, inline: true }
                    )
                    .setColor('#0099ff');
                
                if (backupInfo.iconURL) {
                    embed.setThumbnail(backupInfo.iconURL);
                }
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Info for backup: ${backupId}`);
                await interaction.editReply({ embeds: [embed] });
            } catch (error) {
                console.error('Error fetching backup info:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.editReply({ content: '❌ Error fetching backup info. Make sure the backup ID is correct.' });
            }
        }
        
        if (commandName === 'backup-delete') {
            const backupId = interaction.options.getString('backup-id');
            
            try {
                await backup.remove(backupId);
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Deleted backup: ${backupId}`);
                await interaction.reply({ content: `✅ Backup \`${backupId}\` has been deleted.`, ephemeral: true });
            } catch (error) {
                console.error('Error deleting backup:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.reply({ content: '❌ Error deleting backup. Make sure the backup ID is correct.', ephemeral: true });
            }
        }
        
        if (commandName === 'purge') {
            const amount = interaction.options.getInteger('amount');
            
            await interaction.deferReply({ ephemeral: true });
            
            try {
                let deletedCount = 0;
                const messages = await interaction.channel.messages.fetch({ limit: amount });
                
                // Delete messages one by one (works for messages older than 14 days)
                for (const message of messages.values()) {
                    try {
                        await message.delete();
                        deletedCount++;
                        
                        // Add small delay to avoid rate limits (500ms between deletions)
                        await new Promise(resolve => setTimeout(resolve, 500));
                    } catch (error) {
                        console.error(`Failed to delete message ${message.id}:`, error.message);
                    }
                }
                
                logCommand(commandName, user.id, user.tag, guild.id, true, `Deleted ${deletedCount} messages`);
                await interaction.editReply({ content: `✅ Successfully deleted ${deletedCount} message(s)!` });
            } catch (error) {
                console.error('Error purging messages:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.editReply({ content: '❌ Error deleting messages. Make sure the bot has Manage Messages permission.' });
            }
        }
        
        if (commandName === 'lockdown') {
            const action = interaction.options.getString('action');
            
            try {
                const channel = interaction.channel;
                
                if (action === 'lock') {
                    // Deny @everyone from sending messages
                    await channel.permissionOverwrites.edit(interaction.guild.id, {
                        SendMessages: false
                    });
                    
                    // Allow owner role to send messages
                    if (config.roles.owner) {
                        await channel.permissionOverwrites.edit(config.roles.owner, {
                            SendMessages: true
                        });
                    }
                    
                    // Allow admin role to send messages
                    if (config.roles.admin) {
                        await channel.permissionOverwrites.edit(config.roles.admin, {
                            SendMessages: true
                        });
                    }
                    
                    const lockEmbed = new EmbedBuilder()
                        .setTitle('🔒 Channel Locked')
                        .setDescription('This channel has been locked. Only staff members can send messages.')
                        .setColor('#ff0000')
                        .setFooter({ text: `Locked by ${user.tag}` })
                        .setTimestamp();
                    
                    logCommand(commandName, user.id, user.tag, guild.id, true, `Locked channel: ${channel.name}`);
                    await interaction.reply({ embeds: [lockEmbed] });
                } else {
                    // Remove the permission overwrite for @everyone (restore default)
                    await channel.permissionOverwrites.delete(interaction.guild.id);
                    
                    // Remove permission overwrites for owner and admin roles
                    if (config.roles.owner) {
                        await channel.permissionOverwrites.delete(config.roles.owner).catch(() => {});
                    }
                    if (config.roles.admin) {
                        await channel.permissionOverwrites.delete(config.roles.admin).catch(() => {});
                    }
                    
                    const unlockEmbed = new EmbedBuilder()
                        .setTitle('🔓 Channel Unlocked')
                        .setDescription('This channel has been unlocked. Everyone can send messages again.')
                        .setColor('#00ff00')
                        .setFooter({ text: `Unlocked by ${user.tag}` })
                        .setTimestamp();
                    
                    logCommand(commandName, user.id, user.tag, guild.id, true, `Unlocked channel: ${channel.name}`);
                    await interaction.reply({ embeds: [unlockEmbed] });
                }
            } catch (error) {
                console.error('Error with lockdown:', error);
                logCommand(commandName, user.id, user.tag, guild.id, false, `Error: ${error.message}`);
                await interaction.reply({ content: '❌ Error changing channel lockdown. Make sure the bot has Manage Channels permission.', ephemeral: true });
            }
        }

        if (commandName === 'close-thread') {
            await closeForumThread(interaction);
            logCommand(commandName, user.id, user.tag, guild.id, true, `Thread: ${interaction.channel.name}`);
        }
        
        return;
    }
    
    // Handle button interactions
    if (!interaction.isButton()) return;

    if (interaction.customId === 'verify') {
        try {
            const role = interaction.guild.roles.cache.get(config.roles.verified);
            await interaction.member.roles.add(role);
            
            // Save user role status
            userRolesModule.saveUserRole(interaction.user.id, interaction.guild.id, 'verified');
            
            await interaction.reply({ content: '✅ You have been verified!', ephemeral: true });
        } catch (error) {
            await interaction.reply({ content: '❌ Error verifying you.', ephemeral: true });
        }
    }

    if (interaction.customId === 'create_ticket') {
        await createTicket(interaction, false);
    }

    if (interaction.customId === 'create_mod_ticket') {
        await createModTicket(interaction);
    }

    if (interaction.customId === 'close_ticket') {
        await closeTicket(interaction);
    }

    if (interaction.customId === 'close_mod_ticket') {
        await closeModTicket(interaction);
    }

    if (interaction.customId === 'unban_user') {
        await unbanUserFromTicket(interaction);
    }
});

async function createTicket(interaction, isBanned = false) {
    const userId = interaction.user.id;
    
    if (activeTickets.has(userId) || bannedTickets.has(userId)) {
        return interaction.reply({ content: 'You already have an open ticket!', ephemeral: true });
    }

    try {
        // Use ticket_category if available, otherwise try to use ticket channel as parent
        const parentId = config.channels.ticket_category || null;
        
        const channelOptions = {
            name: isBanned ? `banned-${interaction.user.username}` : `ticket-${interaction.user.username}`,
            type: ChannelType.GuildText,
            permissionOverwrites: [
                {
                    id: interaction.guild.id,
                    deny: [PermissionFlagsBits.ViewChannel]
                },
                {
                    id: interaction.user.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                },
                {
                    id: client.user.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                }
            ]
        };
        
        // Add ticket helper role for regular tickets
        if (!isBanned && config.roles.ticket_helper) {
            channelOptions.permissionOverwrites.push({
                id: config.roles.ticket_helper,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
            });
        }
        
        // Add admin role for banned tickets
        if (isBanned && config.roles.admin) {
            channelOptions.permissionOverwrites.push({
                id: config.roles.admin,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
            });
        }
        
        // Only add parent if it's set
        if (parentId) {
            channelOptions.parent = parentId;
        }
        
        const ticketChannel = await interaction.guild.channels.create(channelOptions);

        if (isBanned) {
            bannedTickets.set(userId, ticketChannel.id);
        } else {
            activeTickets.set(userId, ticketChannel.id);
        }

        const embed = new EmbedBuilder()
            .setTitle(isBanned ? 'Ban Appeal Ticket' : 'Support Ticket')
            .setDescription(isBanned ? 
                `<@${userId}> has been banned. Use the buttons below to manage this ban.` :
                `<@${userId}> opened a ticket. Staff will assist you shortly.`)
            .setColor(isBanned ? '#ff0000' : '#0099ff')
            .setTimestamp();

        const row = new ActionRowBuilder();
        
        if (isBanned) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('unban_user')
                    .setLabel('Unban')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('Close')
                    .setStyle(ButtonStyle.Secondary)
            );
        } else {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('🔒 Close')
                    .setStyle(ButtonStyle.Secondary)
            );
        }

        await ticketChannel.send({ embeds: [embed], components: [row] });
        await interaction.reply({ content: `Ticket created: <#${ticketChannel.id}>`, ephemeral: true });
    } catch (error) {
        console.error('Error creating ticket:', error);
        await interaction.reply({ content: 'Error creating ticket. Make sure ticket_category in config.yml is a valid category ID!', ephemeral: true });
    }
}

async function createModTicket(interaction) {
    const userId = interaction.user.id;
    
    if (modTickets.has(userId)) {
        return interaction.reply({ content: '❌ You already have an open mod support ticket!', ephemeral: true });
    }

    try {
        const parentId = config.channels.ticket_category || null;
        
        const channelOptions = {
            name: `mod-${interaction.user.username}`,
            type: ChannelType.GuildText,
            permissionOverwrites: [
                {
                    id: interaction.guild.id,
                    deny: [PermissionFlagsBits.ViewChannel]
                },
                {
                    id: interaction.user.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                },
                {
                    id: client.user.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                }
            ]
        };
        
        // Add ticket helper role
        if (config.roles.ticket_helper) {
            channelOptions.permissionOverwrites.push({
                id: config.roles.ticket_helper,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
            });
        }
        
        if (parentId) {
            channelOptions.parent = parentId;
        }
        
        const ticketChannel = await interaction.guild.channels.create(channelOptions);
        modTickets.set(userId, ticketChannel.id);

        const embed = new EmbedBuilder()
            .setTitle('🎮 Mod Support Ticket')
            .setDescription(`<@${userId}> opened a mod support ticket. Our mod support team will assist you shortly.\n\nPlease describe your issue with the mod in detail.`)
            .setColor('#9b59b6')
            .setTimestamp();

        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('close_mod_ticket')
                    .setLabel('🔒 Close')
                    .setStyle(ButtonStyle.Secondary)
            );

        await ticketChannel.send({ embeds: [embed], components: [row] });
        await interaction.reply({ content: `✅ Mod support ticket created: <#${ticketChannel.id}>`, ephemeral: true });
    } catch (error) {
        console.error('Error creating mod ticket:', error);
        await interaction.reply({ content: '❌ Error creating mod ticket. Make sure ticket_category in config.yml is a valid category ID!', ephemeral: true });
    }
}

async function createBanTicket(guild, user) {
    const userId = user.id;
    
    // Check if user already has a ban ticket
    if (bannedTickets.has(userId)) {
        return;
    }

    try {
        const parentId = config.channels.ticket_category || null;
        
        const channelOptions = {
            name: `banned-${user.username}`,
            type: ChannelType.GuildText,
            permissionOverwrites: [
                {
                    id: guild.id,
                    deny: [PermissionFlagsBits.ViewChannel]
                },
                {
                    id: userId,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                },
                {
                    id: client.user.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
                }
            ]
        };
        
        // Add admin role for banned tickets
        if (config.roles.admin) {
            channelOptions.permissionOverwrites.push({
                id: config.roles.admin,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
            });
        }
        
        if (parentId) {
            channelOptions.parent = parentId;
        }
        
        const ticketChannel = await guild.channels.create(channelOptions);
        bannedTickets.set(userId, ticketChannel.id);

        const embed = new EmbedBuilder()
            .setTitle('🚫 Ban Appeal Ticket')
            .setDescription(`<@${userId}> has been banned. Use the buttons below to manage this ban.`)
            .setColor('#ff0000')
            .setTimestamp();

        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('unban_user')
                    .setLabel('✅ Unban')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('🔒 Close')
                    .setStyle(ButtonStyle.Secondary)
            );

        await ticketChannel.send({ embeds: [embed], components: [row] });
    } catch (error) {
        console.error('Error creating ban ticket:', error);
    }
}

async function closeTicket(interaction) {
    const channel = interaction.channel;
    
    await interaction.reply('🔒 Closing ticket in 5 seconds...');
    
    setTimeout(async () => {
        for (const [userId, channelId] of activeTickets.entries()) {
            if (channelId === channel.id) {
                activeTickets.delete(userId);
                break;
            }
        }
        for (const [userId, channelId] of bannedTickets.entries()) {
            if (channelId === channel.id) {
                bannedTickets.delete(userId);
                break;
            }
        }
        
        await channel.delete();
    }, 5000);
}

async function closeModTicket(interaction) {
    const channel = interaction.channel;
    
    await interaction.reply('🔒 Closing mod ticket in 5 seconds...');
    
    setTimeout(async () => {
        for (const [userId, channelId] of modTickets.entries()) {
            if (channelId === channel.id) {
                modTickets.delete(userId);
                break;
            }
        }
        
        await channel.delete();
    }, 5000);
}

async function unbanUserFromTicket(interaction) {
    if (!interaction.member.permissions.has(PermissionFlagsBits.BanMembers)) {
        return interaction.reply({ content: 'You need ban permissions!', ephemeral: true });
    }

    const ticketUserId = Array.from(bannedTickets.entries()).find(([_, channelId]) => channelId === interaction.channel.id)?.[0];
    
    if (!ticketUserId) {
        return interaction.reply({ content: 'Could not find ticket owner.', ephemeral: true });
    }

    try {
        const member = await interaction.guild.members.fetch(ticketUserId);
        
        const verifiedRole = interaction.guild.roles.cache.get(config.roles.verified);
        const bannedRole = interaction.guild.roles.cache.get(config.roles.banned);
        
        if (bannedRole) await member.roles.remove(bannedRole);
        if (verifiedRole) await member.roles.add(verifiedRole);
        
        // Update saved role status to verified
        userRolesModule.saveUserRole(ticketUserId, interaction.guild.id, 'verified');
        
        bannedTickets.delete(ticketUserId);
        
        await interaction.reply('✅ User has been unbanned. Closing ticket...');
        
        setTimeout(async () => {
            await interaction.channel.delete();
        }, 3000);
    } catch (error) {
        console.error('Error unbanning user:', error);
        await interaction.reply({ content: '❌ Error unbanning user.', ephemeral: true });
    }
}

client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    const blockedWords = blockedWordsModule.getBlockedWords();
    const content = message.content.toLowerCase();
    
    for (const word of blockedWords) {
        if (content.includes(word.toLowerCase())) {
            try {
                // Delete the message
                await message.delete();
                
                // Increment blocked word count for this user in this guild
                const key = `${message.guild.id}-${message.author.id}`;
                const currentCount = blockedWordCounts.get(key) || 0;
                const newCount = currentCount + 1;
                blockedWordCounts.set(key, newCount);


                // Only apply the banned role after more than 10 uses
                if (newCount > 10) {
                    // Get member object
                    const member = message.member;
                    
                    // Ban the user (add banned role, remove verified role)
                    const verifiedRole = message.guild.roles.cache.get(config.roles.verified);
                    const bannedRole = message.guild.roles.cache.get(config.roles.banned);
                    
                    if (verifiedRole && member.roles.cache.has(verifiedRole.id)) {
                        await member.roles.remove(verifiedRole);
                    }
                    
                    if (bannedRole) {
                        await member.roles.add(bannedRole);
                    }
                    
                    // Save banned status
                    userRolesModule.saveUserRole(message.author.id, message.guild.id, 'banned');
                    blockedWordCounts.delete(key);
                    
                    // Create ban appeal ticket
                    await createBanTicket(message.guild, message.author);
                    
                    // Send notification
                    const banEmbed = new EmbedBuilder()
                        .setTitle('🚫 User Automatically Banned')
                        .setDescription(`<@${message.author.id}> has been automatically banned for repeatedly using blocked words (more than 10 times).\n\nA ban appeal ticket has been created.`)
                        .setColor('#ff0000')
                        .addFields(
                            { name: '👤 User', value: `${message.author.tag}`, inline: true },
                            { name: '🆔 User ID', value: `${message.author.id}`, inline: true },
                            { name: '📝 Last Blocked Word', value: `||${word}||`, inline: true },
                            { name: '🔢 Total Uses', value: `${newCount}`, inline: true }
                        )
                        .setTimestamp();
                    
                    await message.channel.send({ embeds: [banEmbed] }).then(msg => {
                        setTimeout(() => msg.delete(), 10000);
                    });
                    
                } else {
                    // Warn the user
                    const remaining = 10 - newCount;
                    await message.channel.send(`<@${message.author.id}> ⚠️ Blocked word detected. Warning **${newCount}/10** - ${remaining} more will result in a ban.`).then(msg => {
                        setTimeout(() => msg.delete(), 5000);
                    });
                }
            } catch (error) {
                console.error('Error auto-banning user:', error);
            }
            break;
        }
    }

    if (message.content === '!ticket') {
        if (!isAdmin(message.member)) {
            return message.reply('❌ Only administrators can create ticket panels!');
        }
        
        const embed = new EmbedBuilder()
            .setTitle('🎫 Support Ticket System')
            .setDescription('Need help? Click the button below to create a private support ticket.\n\nOur staff will assist you as soon as possible!')
            .setColor('#0099ff');
        
        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('create_ticket')
                    .setLabel('📩 Create Ticket')
                    .setStyle(ButtonStyle.Primary)
            );
        
        await message.channel.send({ embeds: [embed], components: [row] });
        logCommand('ticket (legacy)', message.author.id, message.author.tag, message.guild.id, true, `Channel: ${message.channel.name}`);
    }

    if (message.content === '!close') {
        await closeForumThreadFromMessage(message);
        logCommand('close (prefix)', message.author.id, message.author.tag, message.guild.id, true, `Thread: ${message.channel.name}`);
    }
});


// Web UI Authentication Middleware
function requireAuth(req, res, next) {
    if (req.session.authenticated) {
        next();
    } else {
        res.redirect('/login');
    }
}

// Web UI Routes
app.get('/login', (req, res) => {
    res.sendFile(__dirname + '/public/login.html');
});

app.post('/login', (req, res) => {
    const { username, password } = req.body;
    
    if (username === config.webui.username && password === config.webui.password) {
        req.session.authenticated = true;
        res.redirect('/');
    } else {
        res.redirect('/login?error=1');
    }
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/login');
});

app.get('/', requireAuth, (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

app.get('/api/blocked-words', requireAuth, (req, res) => {
    const words = blockedWordsModule.getBlockedWords();
    res.json({ words });
});

app.post('/api/blocked-words', requireAuth, (req, res) => {
    const { word } = req.body;
    
    if (!word) {
        return res.status(400).json({ error: 'Word is required' });
    }
    
    const success = blockedWordsModule.addBlockedWord(word);
    res.json({ success });
});

app.delete('/api/blocked-words', requireAuth, (req, res) => {
    const { word } = req.body;
    
    const success = blockedWordsModule.removeBlockedWord(word);
    res.json({ success });
});

// Keep-alive endpoint for Replit uptime monitors
app.get('/ping', (req, res) => res.send('OK'));

// Start Web UI Server
const PORT = process.env.PORT || config.webui.port || 8080;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ Web UI running on http://localhost:${PORT}`);
    console.log(`   Username: ${config.webui.username}`);
    console.log(`   Password: ${config.webui.password}`);
});

// Check if a user is allowed to close a thread (admin or thread creator)
function canCloseThread(member, threadId) {
    if (isAdmin(member)) return true;
    const ownerId = threadOwners.get(threadId);
    return ownerId === member.id;
}

// Remove all reactions the bot has added in a thread (so it can't be closed twice)
async function removeBotReactionsInThread(thread) {
    try {
        const messages = await thread.messages.fetch({ limit: 100 });
        for (const msg of messages.values()) {
            if (msg.author.id !== client.user.id) continue;
            for (const reaction of msg.reactions.cache.values()) {
                await reaction.users.remove(client.user.id).catch(() => {});
            }
        }
    } catch (error) {
        console.error('Error removing bot reactions:', error);
    }
}

// Shared close logic
async function doCloseThread(thread, closedByTag) {
    await removeBotReactionsInThread(thread);
    threadOwners.delete(thread.id); // clean up

    const embed = new EmbedBuilder()
        .setTitle('🔒 Thread Closed')
        .setDescription('This thread has been closed. It is now read-only.')
        .setColor('#ff6600')
        .setFooter({ text: `Closed by ${closedByTag}` })
        .setTimestamp();

    await thread.send({ embeds: [embed] });
    await thread.setLocked(true);
    await thread.setArchived(true);
}

// 🔒 reaction on any message in a thread closes it (admin only)
client.on('messageReactionAdd', async (reaction, user) => {
    if (user.bot) return;
    if (reaction.emoji.name !== '🔒') return;

    if (reaction.partial) {
        try { await reaction.fetch(); } catch { return; }
    }

    const channel = reaction.message.channel;
    const guild = reaction.message.guild;
    if (!guild) return;

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member || !canCloseThread(member, channel.id)) return;

    if (!channel.isThread()) return;

    try {
        await doCloseThread(channel, user.tag);
        logCommand('close (reaction)', user.id, user.tag, guild.id, true, `Thread: ${channel.name}`);
    } catch (error) {
        console.error('Error closing thread via reaction:', error);
    }
});

// Helper: close forum thread from slash command interaction
async function closeForumThread(interaction) {
    const channel = interaction.channel;

    if (!channel.isThread()) {
        return interaction.reply({ content: '❌ This command can only be used inside a forum thread!', ephemeral: true });
    }

    if (!canCloseThread(interaction.member, channel.id)) {
        return interaction.reply({ content: '❌ Only the thread creator or an admin can close this thread!', ephemeral: true });
    }

    try {
        await interaction.reply({ content: '🔒 Closing thread...' });
        await doCloseThread(channel, interaction.user.tag);
    } catch (error) {
        console.error('Error closing thread:', error);
        await interaction.followUp({ content: '❌ Failed to close thread. Make sure the bot has Manage Threads permission.', ephemeral: true });
    }
}

// Helper: close forum thread from !close prefix command
async function closeForumThreadFromMessage(message) {
    const channel = message.channel;

    if (!channel.isThread()) {
        return message.reply('❌ This command can only be used inside a forum thread!');
    }

    if (!canCloseThread(message.member, channel.id)) {
        return message.reply('❌ Only the thread creator or an admin can close this thread!');
    }

    try {
        await doCloseThread(channel, message.author.tag);
    } catch (error) {
        console.error('Error closing thread via prefix:', error);
        await message.reply('❌ Failed to close thread. Make sure the bot has Manage Threads permission.');
    }
}

// When a forum thread is created, send a close-instruction message with 🔒 reaction
client.on('threadCreate', async (thread) => {
    if (thread.parent?.type !== ChannelType.GuildForum) return;

    // Store the thread owner
    if (thread.ownerId) threadOwners.set(thread.id, thread.ownerId);

    try {
        const msg = await thread.send('When done, press the 🔒 reaction below to close this thread.');
        await msg.react('🔒');
    } catch (error) {
        console.error('Error sending thread open message:', error);
    }
});

client.login(config.discord.token);

console.log('🚀 Starting Discord bot...');
console.log('📋 Hardcoded rules are active');
console.log('🔐 All slash commands require Administrator permission');
