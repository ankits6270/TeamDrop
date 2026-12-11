namespace TeamDrop.Models;

public record TransferRequest(Guid Id, ConnectedUser Sender, ConnectedUser Receiver, FileMetadata[] Files)
{
    public TransferStatus Status { get; set; }
    public bool Offered { get; set; }
    public bool Answered { get; set; }
    public int Candidates { get; set; }
    public bool Includes(string id) => Sender.Id == id || Receiver.Id == id;
    public string Other(string id) => Sender.Id == id ? Receiver.Id : Sender.Id;
}
