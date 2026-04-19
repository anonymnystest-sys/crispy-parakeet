# Discord Moderation Bot

A feature-rich Discord bot with verification, ticket system, word filtering, and web admin panel.

## Features

- ✅ **Verification System** - Custom rules with button verification
- 🎫 **Ticket System** - Support tickets with auto-close
- 🚫 **Ban Management** - Automatic ban tickets with appeal system
- 📝 **Word Filter** - Block inappropriate words (managed via web UI)
- 🌐 **Web Admin Panel** - Manage blocked words easily
- 👋 **Welcome Messages** - Greet new members

## Setup

1. Install dependencies:
```bash
npm install
```

2. Configure `config.yml` with your Discord IDs:
   - Bot token
   - Channel IDs (welcome, verify, ticket)
   - `ticket_category` - MUST be a Category ID (not a text channel) where tickets will be created
   - Role IDs (verified, banned)
   - Web UI credentials

3. Start the bot:
```bash
npm start
```

The bot will automatically:
- Delete old verification and ticket messages
- Post fresh messages in the configured channels
- Register all slash commands

4. Start the web UI (in a separate terminal):
```bash
npm run webui
```

5. Access the web panel at `http://localhost:8080`

## Usage

### Verification
- Bot automatically posts verification message in verify channel
- Users click the button to get verified role

### Tickets
- Type `!ticket` in any channel to show ticket creation button
- Users click to create a private support ticket
- Admins can ban users from tickets
- Banned users get a special appeal ticket

### Ban System
- When banned from a ticket:
  - Verified role is removed
  - Banned role is added
  - Special ban appeal ticket is created
- Admins can unban or keep ban from the appeal ticket

### Word Filter
- Manage blocked words via web UI
- Messages with blocked words are auto-deleted
- User is notified (message auto-deletes after 5s)

## Slash Commands (Admin Only)

All slash commands require Administrator permission and are logged to `command_logs.txt`:

- `/setup-verify` - Create verification message in current channel
- `/setup-ticket` - Create ticket panel in current channel
- `/add-blocked-word <word>` - Add a word to the filter
- `/remove-blocked-word <word>` - Remove a word from the filter
- `/list-blocked-words` - View all blocked words
- `/close-ticket` - Close the current ticket channel

## Command Logging

All command usage is logged with:
- Timestamp
- Command name
- User ID and username
- Guild ID
- Success/failure status
- Additional details

Logs are saved to `command_logs.txt` in the bot directory.

## Commands

- `!ticket` - Show ticket creation panel

## Web UI

Access at `http://localhost:8080`
- Default username: `admin`
- Default password: `changeme`
- Change these in `config.yml`!

## Auto-Close

Both regular and ban appeal tickets auto-close 5 seconds after clicking the close button.
