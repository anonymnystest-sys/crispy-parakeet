const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'user_roles_data.json');

// Load user roles from file
function loadUserRoles() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const data = fs.readFileSync(DATA_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.error('Error loading user roles:', error);
    }
    return {};
}

// Save user roles to file
function saveUserRoles(userRoles) {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(userRoles, null, 2), 'utf8');
    } catch (error) {
        console.error('Error saving user roles:', error);
    }
}

// Save a user's role status
function saveUserRole(userId, guildId, roleType) {
    const userRoles = loadUserRoles();
    
    if (!userRoles[guildId]) {
        userRoles[guildId] = {};
    }
    
    userRoles[guildId][userId] = {
        roleType: roleType, // 'verified' or 'banned'
        timestamp: new Date().toISOString()
    };
    
    saveUserRoles(userRoles);
}

// Get a user's saved role
function getUserRole(userId, guildId) {
    const userRoles = loadUserRoles();
    
    if (userRoles[guildId] && userRoles[guildId][userId]) {
        return userRoles[guildId][userId].roleType;
    }
    
    return null;
}

// Remove a user's saved role
function removeUserRole(userId, guildId) {
    const userRoles = loadUserRoles();
    
    if (userRoles[guildId] && userRoles[guildId][userId]) {
        delete userRoles[guildId][userId];
        saveUserRoles(userRoles);
    }
}

module.exports = {
    saveUserRole,
    getUserRole,
    removeUserRole
};
