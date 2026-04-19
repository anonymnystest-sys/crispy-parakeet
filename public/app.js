// Load blocked words on page load
document.addEventListener('DOMContentLoaded', async () => {
    await loadBlockedWords();
    
    // Setup form handler
    document.getElementById('addWordForm').addEventListener('submit', addWord);
});

async function loadBlockedWords() {
    try {
        const response = await fetch('/api/blocked-words');
        const data = await response.json();
        
        const wordList = document.getElementById('wordList');
        
        if (data.words.length === 0) {
            wordList.innerHTML = '<div class="empty-state">No blocked words yet. Add some below!</div>';
        } else {
            wordList.innerHTML = data.words.map(word => `
                <div class="word-tag">
                    <span>${escapeHtml(word)}</span>
                    <button onclick="removeWord('${escapeHtml(word)}')">×</button>
                </div>
            `).join('');
        }
    } catch (error) {
        console.error('Error loading blocked words:', error);
        showSuccess('Error loading blocked words', true);
    }
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function showSuccess(message, isError = false) {
    const el = document.getElementById('successMessage');
    el.textContent = message;
    el.style.display = 'block';
    el.style.background = isError ? '#e74c3c' : '#2ecc71';
    setTimeout(() => { el.style.display = 'none'; }, 3000);
}

async function addWord(e) {
    e.preventDefault();
    const word = document.getElementById('newWord').value;
    
    try {
        const response = await fetch('/api/blocked-words', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word })
        });
        
        if (response.ok) {
            showSuccess('Word added successfully!');
            document.getElementById('newWord').value = '';
            await loadBlockedWords();
        } else {
            showSuccess('Error adding word', true);
        }
    } catch (error) {
        console.error('Error adding word:', error);
        showSuccess('Error adding word', true);
    }
}

async function removeWord(word) {
    try {
        const response = await fetch('/api/blocked-words', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word })
        });
        
        if (response.ok) {
            showSuccess('Word removed successfully!');
            await loadBlockedWords();
        } else {
            showSuccess('Error removing word', true);
        }
    } catch (error) {
        console.error('Error removing word:', error);
        showSuccess('Error removing word', true);
    }
}
