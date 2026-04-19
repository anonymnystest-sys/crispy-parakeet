const fs = require('fs');
const yaml = require('js-yaml');

function getBlockedWords() {
    try {
        const config = yaml.load(fs.readFileSync('./config.yml', 'utf8'));
        return config.blocked_words || [];
    } catch (error) {
        console.error('Error reading blocked words:', error);
        return [];
    }
}

function addBlockedWord(word) {
    try {
        const config = yaml.load(fs.readFileSync('./config.yml', 'utf8'));
        
        if (!config.blocked_words) {
            config.blocked_words = [];
        }
        
        if (!config.blocked_words.includes(word)) {
            config.blocked_words.push(word);
            fs.writeFileSync('./config.yml', yaml.dump(config));
            return true;
        }
        
        return false;
    } catch (error) {
        console.error('Error adding blocked word:', error);
        return false;
    }
}

function removeBlockedWord(word) {
    try {
        const config = yaml.load(fs.readFileSync('./config.yml', 'utf8'));
        
        if (config.blocked_words) {
            config.blocked_words = config.blocked_words.filter(w => w !== word);
            fs.writeFileSync('./config.yml', yaml.dump(config));
            return true;
        }
        
        return false;
    } catch (error) {
        console.error('Error removing blocked word:', error);
        return false;
    }
}

module.exports = {
    getBlockedWords,
    addBlockedWord,
    removeBlockedWord
};
