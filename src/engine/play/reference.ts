// What the agent is told about writing game scripts. It goes in the system prompt, so it
// must never vary. It describes `Thing`, the game and the input in game.ts: when one of
// those changes, this changes with it.

export const GAME_API = `A game is the scene, played: press Play and physics and scripts run on a copy of the scene. Stop puts everything back. Nothing a game does changes the scene.

Physics. An object takes part only if it has a body:
- "static" never moves: ground, walls, platforms.
- "dynamic" falls, is pushed and collides: balls, crates, the player.
- "kinematic" is moved only by its script, at the velocity it is given, and pushes dynamic bodies aside: lifts, doors, moving platforms.
The solid form of a body is what the object draws, with everything inside it. A sensor is a body that is passed through and only reports what touches it: a coin, a finish line. The starter Ground has no body until you give it one; without a static body under it, everything falls for ever.

A script is JavaScript attached to an object. Its top level runs once when the game starts, with every object already in place; variables there are the object's own state. It may define any of these functions:
- update(dt)            every step, 60 times a second; dt is the length of a step in seconds
- collide(other)        when this object's body starts to touch another object's, or something enters this sensor
- message(name, data)   when another script calls send(name, data) on this object
In scope are self (the object the script is on), game, input and props (the settings given where the script was attached, so one script can serve many objects).

An object: self, other, or what game.find returns.
- name, id, alive
- position, rotation (degrees), scale, velocity (units a second), spin (degrees a second). Each has x, y and z to read and set (self.position.y += 1) and can be set whole (self.velocity = [0, 5, 0]). For an object inside a group they are relative to the group.
- visible. A hidden object takes no part: no physics, and its scripts do not run. Hide an object to keep it as a template for clone().
- color = "#rrggbb" sets the color of a shape
- grounded: true while its body stands on something
- push(x, y, z): a shove
- lookAt(object) or lookAt(x, y, z): turns its front (-Z) that way. distanceTo(object or x, y, z)
- clone({ position, rotation, velocity }) returns a copy, with its scripts started. destroy() removes it
- send(name, data), find(childName), parent, children

game:
- time: seconds since the start
- find(name) gives an object or null; findAll(name) gives a list. "Coin" also finds "Coin 2" and "Coin 3"
- hud(label, value) shows "label: value" in the corner; message(text, seconds) shows words in the middle
- win(text) and lose(text) end the game with a banner; restart() starts it again
- raycast(from, direction, distance) gives { thing, point, distance } for the first body hit, or null
- log(...) writes to the log that run_game reports

input:
- down(key) while held; pressed(key) on the step it goes down; released(key)
- keys: "a" to "z", "0" to "9", "space", "enter", "shift", "left", "right", "up", "down"
- input.x is -1, 0 or 1 from A and D or the left and right arrows; input.y is 1 for W or up, -1 for S or down

Rules of thumb:
- Move a body by setting its velocity, and leave the part you do not steer alone: self.velocity.x = input.x * 5 keeps the fall in velocity.y. Setting the position of a dynamic body every step carries it through walls.
- A character is a dynamic body with lock_rotation, so that it does not tip over. Jump with: if (input.pressed("space") && self.grounded) self.velocity.y = 6.
- Forward is -Z and right is +X. One unit is about a metre; gravity is 9.81.
- The game is seen through the first camera object in the scene. Without one, it is seen through the user's own view. For a camera that follows, give the camera a script: in update, set self.position from the player's and call self.lookAt(player).
- An error in a script stops that function only, and is reported. After writing or changing scripts, play the game with run_game and read what it reports.

Example, a player that runs and jumps and collects coins:
// on the Player (dynamic, lock_rotation), with props { speed: 5 }
let score = 0;
function update(dt) {
  self.velocity.x = input.x * props.speed;
  self.velocity.z = -input.y * props.speed;
  if (input.pressed("space") && self.grounded) self.velocity.y = 6;
  if (self.position.y < -10) game.lose("You fell");
}
function message(name, amount) {
  if (name !== "coin") return;
  score += amount;
  game.hud("Coins", score);
  if (game.findAll("Coin").length === 0) game.win("All coins collected!");
}
// on each Coin (static, sensor)
function update(dt) { self.rotation.y += 120 * dt; }
function collide(other) {
  if (other.name !== "Player") return;
  self.destroy();
  other.send("coin", 1);
}`;
